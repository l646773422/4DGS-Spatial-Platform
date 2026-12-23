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
    /// and draws all active GaussianSplatRenderer actors after opaques with full depth test
    /// and Single-Pass Stereo Instanced XR support.
    /// </summary>
    public sealed class GaussianSplatRenderFeature : ScriptableRendererFeature
    {
        public RenderPassEvent injectionPoint = RenderPassEvent.BeforeRenderingTransparents;

        private GaussianSplatRenderPass _pass;

        public override void Create()
        {
            _pass = new GaussianSplatRenderPass
            {
                renderPassEvent = injectionPoint
            };
        }

        public override void AddRenderPasses(ScriptableRenderer renderer, ref RenderingData renderingData)
        {
            if (GaussianSplatRenderer.ActiveRenderers.Count == 0) return;
            _pass.renderPassEvent = injectionPoint;
            renderer.EnqueuePass(_pass);
        }

        private sealed class GaussianSplatRenderPass : ScriptableRenderPass
        {
            private const string PassName = "LuminaGaussianSplats";

#if UNITY_6000_0_OR_NEWER
            private sealed class ComputePassData
            {
                public Camera Camera;
            }

            private sealed class RasterPassData
            {
            }

            public override void RecordRenderGraph(RenderGraph renderGraph, ContextContainer frameData)
            {
                if (GaussianSplatRenderer.ActiveRenderers.Count == 0) return;

                var cameraData = frameData.Get<UniversalCameraData>();
                var resourceData = frameData.Get<UniversalResourceData>();

                using (var builder = renderGraph.AddUnsafePass<ComputePassData>(PassName + "_Sort", out var data))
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

                using (var builder = renderGraph.AddRasterRenderPass<RasterPassData>(PassName + "_Draw", out _))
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
                Camera cam = renderingData.cameraData.camera;
                for (int i = 0; i < renderers.Count; i++)
                {
                    var r = renderers[i];
                    if (r == null || !r.isActiveAndEnabled || !r.HasData) continue;
                    r.EnqueuePreprocessAndSort(cmd, cam);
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
    }
}
