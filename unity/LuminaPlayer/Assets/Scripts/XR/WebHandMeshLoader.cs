using System;
using System.Collections.Generic;
using System.Text;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.XR.Hands;

namespace Lumina.XR
{
    /// <summary>
    /// 1:1 C# port of ar/xr/objects/virtual-hand.js loadHandProfile().
    /// Parses the exact Web rigged 25-joint anatomical hand GLBs (Resources/Hands/left.bytes & right.bytes,
    /// copied verbatim from ar/vendor/hands/left.glb & right.glb) with POSITION, NORMAL, JOINTS_0, WEIGHTS_0,
    /// triangle indices, inverseBindMatrices, and exact WebXR 25-joint skeleton mapping.
    /// </summary>
    public sealed class WebHandProfile
    {
        public Mesh Mesh;
        public XRHandJointID[] JointOrder;       // Length 25: maps skin bone i -> Unity XRHandJointID
        public Matrix4x4[] InverseBindMatrices;  // Length 25: glTF RH inverse bind matrices
    }

    public static class WebHandMeshLoader
    {
        private static readonly (string WebName, XRHandJointID UnityId)[] WebJointMap =
        {
            ("wrist", XRHandJointID.Wrist),
            ("thumb-metacarpal", XRHandJointID.ThumbMetacarpal),
            ("thumb-phalanx-proximal", XRHandJointID.ThumbProximal),
            ("thumb-phalanx-distal", XRHandJointID.ThumbDistal),
            ("thumb-tip", XRHandJointID.ThumbTip),
            ("index-finger-metacarpal", XRHandJointID.IndexMetacarpal),
            ("index-finger-phalanx-proximal", XRHandJointID.IndexProximal),
            ("index-finger-phalanx-intermediate", XRHandJointID.IndexIntermediate),
            ("index-finger-phalanx-distal", XRHandJointID.IndexDistal),
            ("index-finger-tip", XRHandJointID.IndexTip),
            ("middle-finger-metacarpal", XRHandJointID.MiddleMetacarpal),
            ("middle-finger-phalanx-proximal", XRHandJointID.MiddleProximal),
            ("middle-finger-phalanx-intermediate", XRHandJointID.MiddleIntermediate),
            ("middle-finger-phalanx-distal", XRHandJointID.MiddleDistal),
            ("middle-finger-tip", XRHandJointID.MiddleTip),
            ("ring-finger-metacarpal", XRHandJointID.RingMetacarpal),
            ("ring-finger-phalanx-proximal", XRHandJointID.RingProximal),
            ("ring-finger-phalanx-intermediate", XRHandJointID.RingIntermediate),
            ("ring-finger-phalanx-distal", XRHandJointID.RingDistal),
            ("ring-finger-tip", XRHandJointID.RingTip),
            ("pinky-finger-metacarpal", XRHandJointID.LittleMetacarpal),
            ("pinky-finger-phalanx-proximal", XRHandJointID.LittleProximal),
            ("pinky-finger-phalanx-intermediate", XRHandJointID.LittleIntermediate),
            ("pinky-finger-phalanx-distal", XRHandJointID.LittleDistal),
            ("pinky-finger-tip", XRHandJointID.LittleTip)
        };

        public static WebHandProfile LoadFromResources(string side)
        {
            TextAsset asset = Resources.Load<TextAsset>($"Hands/{side}");
            if (asset == null || asset.bytes == null || asset.bytes.Length < 28)
            {
                Debug.LogWarning($"[Lumina.Hands] Resources/Hands/{side}.bytes not found.");
                return null;
            }
            return ParseGlb(asset.bytes, side);
        }

        private static WebHandProfile ParseGlb(byte[] buf, string side)
        {
            uint magic = BitConverter.ToUInt32(buf, 0);
            uint version = BitConverter.ToUInt32(buf, 4);
            if (magic != 0x46546C67u || version != 2u) return null;

            int jsonLen = (int)BitConverter.ToUInt32(buf, 12);
            int binHeader = 20 + jsonLen;
            if (binHeader + 8 > buf.Length) return null;
            int binLen = (int)BitConverter.ToUInt32(buf, binHeader);
            int binOff = binHeader + 8;
            if (binOff + binLen > buf.Length) return null;

            var doc = JObject.Parse(Encoding.UTF8.GetString(buf, 20, jsonLen));
            var prim = doc["meshes"]?[0]?["primitives"]?[0];
            var attrs = prim?["attributes"];
            var skin = doc["skins"]?[0];
            var nodes = doc["nodes"] as JArray;
            var accessors = doc["accessors"] as JArray;
            var views = doc["bufferViews"] as JArray;
            if (prim == null || attrs == null || skin == null || nodes == null || accessors == null || views == null)
                return null;

            (int off, int count) Accessor(int idx)
            {
                var a = accessors[idx];
                var v = views[a.Value<int>("bufferView")];
                int o = binOff + (v.Value<int?>("byteOffset") ?? 0) + (a.Value<int?>("byteOffset") ?? 0);
                return (o, a.Value<int>("count"));
            }

            var posAcc = Accessor(attrs.Value<int>("POSITION"));
            var normAcc = Accessor(attrs.Value<int>("NORMAL"));
            var jntAcc = Accessor(attrs.Value<int>("JOINTS_0"));
            var wgtAcc = Accessor(attrs.Value<int>("WEIGHTS_0"));
            var idxAcc = Accessor(prim.Value<int>("indices"));
            var ibmAcc = Accessor(skin.Value<int>("inverseBindMatrices"));

            int vCount = posAcc.count;
            var verts = new Vector3[vCount];
            var norms = new Vector3[vCount];
            var joints = new List<Vector4>(vCount);
            var weights = new List<Vector4>(vCount);

            for (int i = 0; i < vCount; i++)
            {
                int po = posAcc.off + i * 12;
                verts[i] = new Vector3(
                    BitConverter.ToSingle(buf, po),
                    BitConverter.ToSingle(buf, po + 4),
                    BitConverter.ToSingle(buf, po + 8));

                int no = normAcc.off + i * 12;
                norms[i] = new Vector3(
                    BitConverter.ToSingle(buf, no),
                    BitConverter.ToSingle(buf, no + 4),
                    BitConverter.ToSingle(buf, no + 8));

                int jo = jntAcc.off + i * 4;
                joints.Add(new Vector4(buf[jo], buf[jo + 1], buf[jo + 2], buf[jo + 3]));

                int wo = wgtAcc.off + i * 16;
                weights.Add(new Vector4(
                    BitConverter.ToSingle(buf, wo),
                    BitConverter.ToSingle(buf, wo + 4),
                    BitConverter.ToSingle(buf, wo + 8),
                    BitConverter.ToSingle(buf, wo + 12)));
            }

            // Flip triangle winding once because converting RH -> Unity LH via S = diag(1, 1, -1) flips handedness
            var tris = new int[idxAcc.count];
            for (int i = 0; i + 2 < idxAcc.count; i += 3)
            {
                int io = idxAcc.off + i * 2;
                tris[i + 0] = BitConverter.ToUInt16(buf, io);
                tris[i + 1] = BitConverter.ToUInt16(buf, io + 4);
                tris[i + 2] = BitConverter.ToUInt16(buf, io + 2);
            }

            var skinJoints = skin["joints"] as JArray;
            int jCount = skinJoints.Count;
            var jointOrder = new XRHandJointID[jCount];
            var ibms = new Matrix4x4[jCount];

            for (int i = 0; i < jCount; i++)
            {
                string jName = nodes[skinJoints[i].Value<int>()]?.Value<string>("name") ?? "";
                XRHandJointID mapped = XRHandJointID.Wrist;
                for (int k = 0; k < WebJointMap.Length; k++)
                {
                    if (WebJointMap[k].WebName == jName) { mapped = WebJointMap[k].UnityId; break; }
                }
                jointOrder[i] = mapped;

                // glTF matrices are column-major 16 floats (matches Unity Matrix4x4 column layout m00,m10,m20,m30...)
                int mo = ibmAcc.off + i * 64;
                Matrix4x4 m = new Matrix4x4();
                for (int col = 0; col < 4; col++)
                {
                    for (int row = 0; row < 4; row++)
                    {
                        m[row, col] = BitConverter.ToSingle(buf, mo + (col * 4 + row) * 4);
                    }
                }
                ibms[i] = m;
            }

            var mesh = new Mesh { name = $"WebVirtualHand_{side}" };
            mesh.vertices = verts;
            mesh.normals = norms;
            mesh.SetUVs(1, joints);
            mesh.SetUVs(2, weights);
            mesh.triangles = tris;
            // Generous bounds because vertices are displaced into world space by 25 bone matrices in vertex shader
            mesh.bounds = new Bounds(Vector3.zero, Vector3.one * 20f);

            Debug.Log($"[Lumina.Hands] Loaded Web rigged hand '{side}.glb' ({vCount} verts, {tris.Length / 3} tris, {jCount} joints)");
            return new WebHandProfile { Mesh = mesh, JointOrder = jointOrder, InverseBindMatrices = ibms };
        }
    }
}
