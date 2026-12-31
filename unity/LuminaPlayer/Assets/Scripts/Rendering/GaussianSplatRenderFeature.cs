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
            public RTHandle DestRTHandle;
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
            // Never force an intermediate RT here: changing URP's memoryless NativeRenderPass
            // or foveation path during capture causes Heisenberg false-positive screenshots.
            _stereoCapturePass = new StereoEyeCapturePass
            {
                renderPassEvent = RenderPassEvent.AfterRenderingTransparents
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
                !renderingData.cameraData.xr.enabled &&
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
                var cameraData = frameData.Get<UniversalCameraData>();
                using (var builder = renderGraph.AddRasterRenderPass<RasterPassData>(PassName, out _))
                {
                    builder.SetRenderAttachment(resourceData.activeColorTexture, 0, AccessFlags.Write);
                    // Match URP DrawObjectsPass / DrawSkyboxPass (AccessFlags.Write -> SubPassFlags.None)
                    // so NativePassCompiler merges Opaque + Skybox + 4DGS + Transparent into one subpass.
                    // The 4DGS shader itself uses ZWrite Off / ZTest LEqual so depth contents are preserved.
                    builder.SetRenderAttachmentDepth(resourceData.activeDepthTexture, AccessFlags.Write);
                    builder.AllowPassCulling(false);
                    // CRITICAL: Match URP DrawObjectsPass / DrawSkyboxPass foveated rasterization state!
                    // Without EnableFoveatedRasterization, NativePassData.CanMerge breaks the NativeRenderPass
                    // with PassBreakReason.FRStateMismatch, causing memoryless 4x MSAA eye attachments
                    // (optimizeBufferDiscards=1) to be discarded black before DrawTransparentObjects!
                    if (cameraData.xr.enabled)
                    {
                        Rect camRect = cameraData.camera != null ? cameraData.camera.rect : new Rect(0f, 0f, 1f, 1f);
                        bool isDefaultViewport = Mathf.Approximately(camRect.x, 0f) && Mathf.Approximately(camRect.y, 0f) &&
                                                 Mathf.Approximately(camRect.width, 1f) && Mathf.Approximately(camRect.height, 1f);
                        bool passSupportsFoveation = resourceData.isActiveTargetBackBuffer || isDefaultViewport;
                        builder.EnableFoveatedRasterization(cameraData.xr.supportsFoveatedRendering && passSupportsFoveation);
                    }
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
                if (req == null || req.Completed || req.DestRTHandle == null) return;

                var resourceData = frameData.Get<UniversalResourceData>();
                var cameraData = frameData.Get<UniversalCameraData>();
                TextureHandle src = resourceData.activeColorTexture;
                if (!src.IsValid()) return;

                TextureHandle dstHandle = renderGraph.ImportTexture(req.DestRTHandle);
                using (var builder = renderGraph.AddRasterRenderPass<CapturePassData>("LuminaStereoEyeCapture", out var data))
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
                    builder.SetRenderAttachment(dstHandle, 0, AccessFlags.WriteAll);
                    builder.AllowPassCulling(false);
                    builder.SetRenderFunc(static (CapturePassData d, RasterGraphContext ctx) =>
                    {
                        var r = d.Request;
                        if (r == null || r.Completed) return;
                        try
                        {
                            Blitter.BlitTexture(ctx.cmd, (RTHandle)d.SourceColor, new Vector4(1f, 1f, 0f, 0f), 0f, true);
                            r.Diag = $"rg-blitter {d.SrcWidth}x{d.SrcHeight} slices={d.SrcSlices} msaa={d.SrcMsaa} fmt={d.SrcFormat} bb={d.IsBackBuffer}";
                        }
                        catch (Exception ex)
                        {
                            r.Diag = $"rg-blitter-err: {ex.Message}";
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
