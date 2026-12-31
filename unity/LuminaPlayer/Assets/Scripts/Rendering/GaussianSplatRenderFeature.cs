using System;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
#if UNITY_6000_0_OR_NEWER
using UnityEngine.Rendering.RenderGraphModule;
#endif

namespace Lumina.Rendering
{
    /// <summary>
    /// URP ScriptableRendererFeature that dispatches GPU Compute preprocess + radix sort
    /// BEFORE opaque rendering (keeping Opaques + Skybox + Splats + Transparents inside a single
    /// unbroken Vulkan NativeRenderPass on Adreno/PICO tile GPUs) and draws all active
    /// GaussianSplatRenderer actors after opaques with full depth test and Single-Pass Stereo XR.
    /// Also hosts an on-demand zero-overhead AfterRendering stereo eye capture pass for E2E verification.
    /// </summary>
    public sealed class GaussianSplatRenderFeature : ScriptableRendererFeature
    {
        public RenderPassEvent injectionPoint = RenderPassEvent.BeforeRenderingTransparents;

        /// <summary>
        /// One-shot real stereo eye capture request (dormant/zero-cost when null).
        /// Populated only by LuminaAutomationServer during GET /screenshot?mode=stereo.
        /// </summary>
        public sealed class StereoCaptureRequest
        {
            public Camera TargetCamera;
            public RenderTexture Destination;
            public RenderTexture Staging2D;
            public Material BlitMaterial;
            public volatile bool Completed;
            public string Diag;
        }

        public static StereoCaptureRequest PendingStereoCapture;

        private GaussianSplatSortPass _sortPass;
        private GaussianSplatDrawPass _drawPass;
        private StereoEyeCapturePass _stereoCapturePass;

        public override void Create()
        {
            _sortPass = new GaussianSplatSortPass
            {
                renderPassEvent = RenderPassEvent.BeforeRenderingOpaques
            };
            _drawPass = new GaussianSplatDrawPass
            {
                renderPassEvent = injectionPoint
            };
            _stereoCapturePass = new StereoEyeCapturePass
            {
                renderPassEvent = RenderPassEvent.AfterRendering
            };
        }

        public override void AddRenderPasses(ScriptableRenderer renderer, ref RenderingData renderingData)
        {
            if (GaussianSplatRenderer.ActiveRenderers.Count > 0)
            {
                _sortPass.renderPassEvent = RenderPassEvent.BeforeRenderingOpaques;
                _drawPass.renderPassEvent = injectionPoint;
                renderer.EnqueuePass(_sortPass);
                renderer.EnqueuePass(_drawPass);
            }

            var capReq = PendingStereoCapture;
            if (capReq != null && !capReq.Completed &&
                (capReq.TargetCamera == null || renderingData.cameraData.camera == capReq.TargetCamera))
            {
                _stereoCapturePass.Request = capReq;
                renderer.EnqueuePass(_stereoCapturePass);
            }
        }

        private sealed class GaussianSplatSortPass : ScriptableRenderPass
        {
            private const string PassName = "LuminaGaussianSplats_Sort";

#if UNITY_6000_0_OR_NEWER
            private sealed class ComputePassData
            {
                public Camera Camera;
            }

            public override void RecordRenderGraph(RenderGraph renderGraph, ContextContainer frameData)
            {
                if (GaussianSplatRenderer.ActiveRenderers.Count == 0) return;

                var cameraData = frameData.Get<UniversalCameraData>();
                using (var builder = renderGraph.AddUnsafePass<ComputePassData>(PassName, out var data))
                {
                    data.Camera = cameraData.camera;
                    builder.AllowPassCulling(false);
                    builder.SetRenderFunc(static (ComputePassData passData, UnsafeGraphContext ctx) =>
                    {
                        var cmd = CommandBufferHelpers.GetNativeCommandBuffer(ctx.cmd);
                        var renderers = GaussianSplatRenderer.ActiveRenderers;
                        for (int i = 0; i < renderers.Count; i++)
                        {
                            var r = renderers[i];
                            if (r == null || !r.isActiveAndEnabled || !r.HasData) continue;
                            r.EnqueuePreprocessAndSort(cmd, passData.Camera);
                        }
                    });
                }
            }
#endif

            [System.Obsolete("Compatibility Mode fallback for non-RenderGraph URP.")]
            public override void Execute(ScriptableRenderContext context, ref RenderingData renderingData)
            {
                var renderers = GaussianSplatRenderer.ActiveRenderers;
                if (renderers.Count == 0) return;

                CommandBuffer cmd = CommandBufferPool.Get(PassName);
                Camera cam = renderingData.cameraData.camera;
                for (int i = 0; i < renderers.Count; i++)
                {
                    var r = renderers[i];
                    if (r == null || !r.isActiveAndEnabled || !r.HasData) continue;
                    r.EnqueuePreprocessAndSort(cmd, cam);
                }
                context.ExecuteCommandBuffer(cmd);
                CommandBufferPool.Release(cmd);
            }
        }

        private sealed class GaussianSplatDrawPass : ScriptableRenderPass
        {
            private const string PassName = "LuminaGaussianSplats_Draw";

#if UNITY_6000_0_OR_NEWER
            private sealed class RasterPassData
            {
            }

            public override void RecordRenderGraph(RenderGraph renderGraph, ContextContainer frameData)
            {
                if (GaussianSplatRenderer.ActiveRenderers.Count == 0) return;

                var resourceData = frameData.Get<UniversalResourceData>();
                using (var builder = renderGraph.AddRasterRenderPass<RasterPassData>(PassName, out _))
                {
                    builder.SetRenderAttachment(resourceData.activeColorTexture, 0, AccessFlags.Write);
                    builder.SetRenderAttachmentDepth(resourceData.activeDepthTexture, AccessFlags.Read);
                    builder.AllowPassCulling(false);
                    builder.SetRenderFunc(static (RasterPassData _, RasterGraphContext ctx) =>
                    {
                        var renderers = GaussianSplatRenderer.ActiveRenderers;
                        for (int i = 0; i < renderers.Count; i++)
                        {
                            var r = renderers[i];
                            if (r == null || !r.isActiveAndEnabled || !r.HasData) continue;
                            r.PrepareDrawMaterial();
                            ctx.cmd.DrawProceduralIndirect(
                                Matrix4x4.identity,
                                r.RenderMaterial,
                                0,
                                MeshTopology.Triangles,
                                r.IndirectDrawArgs);
                        }
                    });
                }
            }
#endif

            [System.Obsolete("Compatibility Mode fallback for non-RenderGraph URP.")]
            public override void Execute(ScriptableRenderContext context, ref RenderingData renderingData)
            {
                var renderers = GaussianSplatRenderer.ActiveRenderers;
                if (renderers.Count == 0) return;

                CommandBuffer cmd = CommandBufferPool.Get(PassName);
                for (int i = 0; i < renderers.Count; i++)
                {
                    var r = renderers[i];
                    if (r == null || !r.isActiveAndEnabled || !r.HasData) continue;
                    r.PrepareDrawMaterial();
                    cmd.DrawProceduralIndirect(
                        Matrix4x4.identity,
                        r.RenderMaterial,
                        0,
                        MeshTopology.Triangles,
                        r.IndirectDrawArgs);
                }
                context.ExecuteCommandBuffer(cmd);
                CommandBufferPool.Release(cmd);
            }
        }

        private sealed class StereoEyeCapturePass : ScriptableRenderPass
        {
            public StereoCaptureRequest Request;

#if UNITY_6000_0_OR_NEWER
            private sealed class CapturePassData
            {
                public TextureHandle SourceColor;
                public StereoCaptureRequest Request;
                public int SrcWidth;
                public int SrcHeight;
                public int SrcSlices;
                public int SrcMsaa;
                public string SrcFormat;
                public bool IsBackBuffer;
            }

            public override void RecordRenderGraph(RenderGraph renderGraph, ContextContainer frameData)
            {
                var req = Request;
                if (req == null || req.Completed || req.Destination == null) return;

                var resourceData = frameData.Get<UniversalResourceData>();
                var cameraData = frameData.Get<UniversalCameraData>();
                TextureHandle src = resourceData.activeColorTexture;
                if (!src.IsValid()) return;

                using (var builder = renderGraph.AddUnsafePass<CapturePassData>("LuminaStereoEyeCapture", out var data))
                {
                    data.SourceColor = src;
                    data.Request = req;
                    data.SrcWidth = cameraData.cameraTargetDescriptor.width;
                    data.SrcHeight = cameraData.cameraTargetDescriptor.height;
                    data.SrcSlices = cameraData.cameraTargetDescriptor.volumeDepth;
                    data.SrcMsaa = cameraData.cameraTargetDescriptor.msaaSamples;
                    data.SrcFormat = cameraData.cameraTargetDescriptor.graphicsFormat.ToString();
                    data.IsBackBuffer = resourceData.isActiveTargetBackBuffer;

                    builder.UseTexture(src, AccessFlags.Read);
                    builder.AllowPassCulling(false);
                    builder.SetRenderFunc(static (CapturePassData d, UnsafeGraphContext ctx) =>
                    {
                        var r = d.Request;
                        if (r == null || r.Completed) return;
                        try
                        {
                            var cmd = CommandBufferHelpers.GetNativeCommandBuffer(ctx.cmd);
                            RTHandle srcRt = d.SourceColor;
                            if (r.Staging2D != null &&
                                r.Staging2D.width == d.SrcWidth &&
                                r.Staging2D.height == d.SrcHeight)
                            {
                                // vkCmdCopyImage (TRANSFER_SRC_BIT) works even when OpenXR swapchain lacks SAMPLED_BIT
                                cmd.CopyTexture(srcRt, 0, 0, r.Staging2D, 0, 0);
                                cmd.Blit(r.Staging2D, r.Destination);
                                r.Diag = $"rg-copy {d.SrcWidth}x{d.SrcHeight} slices={d.SrcSlices} msaa={d.SrcMsaa} fmt={d.SrcFormat} bb={d.IsBackBuffer}";
                            }
                            else if (r.BlitMaterial != null)
                            {
                                bool isArr = d.SrcSlices > 1;
                                if (isArr) r.BlitMaterial.SetTexture("_SourceTex", srcRt);
                                else r.BlitMaterial.SetTexture("_SourceTex2D", srcRt);
                                r.BlitMaterial.SetFloat("_UseArray", isArr ? 1f : 0f);
                                r.BlitMaterial.SetFloat("_SourceTexArraySlice", 0f);
                                r.BlitMaterial.SetFloat("_FlipY", 0f);
                                r.BlitMaterial.SetVector("_ScaleBias", new Vector4(1f, 1f, 0f, 0f));
                                cmd.SetRenderTarget(r.Destination);
                                cmd.ClearRenderTarget(false, true, Color.black);
                                cmd.DrawProcedural(Matrix4x4.identity, r.BlitMaterial, 0, MeshTopology.Triangles, 3, 1);
                                r.Diag = $"rg-blit {d.SrcWidth}x{d.SrcHeight} slices={d.SrcSlices} msaa={d.SrcMsaa} fmt={d.SrcFormat} bb={d.IsBackBuffer}";
                            }
                        }
                        catch (Exception ex)
                        {
                            r.Diag = $"rg-capture-err: {ex.Message}";
                        }
                        finally
                        {
                            r.Completed = true;
                        }
                    });
                }
            }
#endif
        }
    }
}
