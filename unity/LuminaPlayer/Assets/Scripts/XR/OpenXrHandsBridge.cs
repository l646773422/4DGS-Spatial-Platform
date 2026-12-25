using System.Collections.Generic;
using Lumina.Core;
using UnityEngine;
using UnityEngine.XR;
using UnityEngine.XR.Hands;

namespace Lumina.XR
{
    /// <summary>
    /// Bridges Unity OpenXR XRHandSubsystem (com.unity.xr.hands) to Lumina.Core.HandFrame21
    /// and renders articulated Virtual Hands with 3 selectable skins (Titanium / Frosted / Ghost).
    /// </summary>
    public sealed class OpenXrHandsBridge : MonoBehaviour
    {
        public bool showVirtualHands = true;
        public int skinMode; // 0=Titanium, 1=Frosted, 2=Ghost

        public HandFrame21 LeftHand { get; private set; }
        public HandFrame21 RightHand { get; private set; }
        public bool AnyHandTracked => LeftHand.Tracked || RightHand.Tracked;

        public string ActiveSkinLabel => skinMode switch
        {
            1 => "磨砂琉璃 (Frosted)",
            2 => "全息幽灵 (Ghost)",
            _ => "钛灰金属 (Titanium)"
        };

        private static readonly XRHandJointID[] Map21 =
        {
            XRHandJointID.Wrist,
            XRHandJointID.ThumbMetacarpal, XRHandJointID.ThumbProximal, XRHandJointID.ThumbDistal, XRHandJointID.ThumbTip,
            XRHandJointID.IndexProximal,   XRHandJointID.IndexIntermediate,  XRHandJointID.IndexDistal,  XRHandJointID.IndexTip,
            XRHandJointID.MiddleProximal,  XRHandJointID.MiddleIntermediate, XRHandJointID.MiddleDistal, XRHandJointID.MiddleTip,
            XRHandJointID.RingProximal,    XRHandJointID.RingIntermediate,   XRHandJointID.RingDistal,   XRHandJointID.RingTip,
            XRHandJointID.LittleProximal,  XRHandJointID.LittleIntermediate, XRHandJointID.LittleDistal, XRHandJointID.LittleTip
        };

        private static readonly (int A, int B)[] BonePairs =
        {
            (0,1),(1,2),(2,3),(3,4),
            (0,5),(5,6),(6,7),(7,8),
            (0,9),(9,10),(10,11),(11,12),
            (0,13),(13,14),(14,15),(15,16),
            (0,17),(17,18),(18,19),(19,20),
            (5,9),(9,13),(13,17)
        };

        private sealed class VirtualHandRig
        {
            public GameObject Root;
            public Transform[] JointVisuals;
            public Transform[] BoneVisuals;
        }

        private readonly List<XRHandSubsystem> _subsystems = new List<XRHandSubsystem>();
        private XRHandSubsystem _subsystem;
        private readonly Float3[] _leftJoints = new Float3[21];
        private readonly Float3[] _rightJoints = new Float3[21];
        private Vector3 _prevLeftPalm, _prevRightPalm;
        private bool _hasPrevLeft, _hasPrevRight;

        private VirtualHandRig _leftRig, _rightRig;
        private Material _handMat;
        private Material _tipMat;

        private void Awake()
        {
            BuildHandRigs();
            ApplySkinMaterial();
        }

        private void OnDestroy()
        {
            if (_handMat != null) Destroy(_handMat);
            if (_tipMat != null) Destroy(_tipMat);
        }

        public void CycleSkin()
        {
            skinMode = (skinMode + 1) % 3;
            ApplySkinMaterial();
            Debug.Log($"[Lumina.Hands] Virtual Hand skin -> {ActiveSkinLabel}");
        }

        public void PollHands(float dt)
        {
            if (!XRSettings.isDeviceActive)
            {
                LeftHand = default;
                RightHand = default;
                SetRigActive(_leftRig, false);
                SetRigActive(_rightRig, false);
                return;
            }

            if (_subsystem == null || !_subsystem.running)
            {
                _subsystems.Clear();
                SubsystemManager.GetSubsystems(_subsystems);
                _subsystem = _subsystems.Count > 0 ? _subsystems[0] : null;
            }

            if (_subsystem == null || !_subsystem.running)
            {
                LeftHand = default;
                RightHand = default;
                SetRigActive(_leftRig, false);
                SetRigActive(_rightRig, false);
                return;
            }

            LeftHand = ReadHand(_subsystem.leftHand, isRight: false, _leftJoints, ref _prevLeftPalm, ref _hasPrevLeft, dt);
            RightHand = ReadHand(_subsystem.rightHand, isRight: true, _rightJoints, ref _prevRightPalm, ref _hasPrevRight, dt);

            UpdateRigVisuals(_leftRig, LeftHand);
            UpdateRigVisuals(_rightRig, RightHand);
        }

        private static HandFrame21 ReadHand(XRHand hand, bool isRight, Float3[] jointsBuf,
            ref Vector3 prevPalm, ref bool hasPrev, float dt)
        {
            if (!hand.isTracked)
            {
                hasPrev = false;
                return default;
            }

            for (int i = 0; i < 21; i++)
            {
                var joint = hand.GetJoint(Map21[i]);
                if (!joint.TryGetPose(out Pose pose))
                {
                    hasPrev = false;
                    return default;
                }
                Vector3 p = pose.position;
                jointsBuf[i] = new Float3(p.x, p.y, p.z);
            }

            Vector3 wrist = ToVec3(jointsBuf[0]);
            Vector3 idxMcp = ToVec3(jointsBuf[5]);
            Vector3 midMcp = ToVec3(jointsBuf[9]);
            Vector3 litMcp = ToVec3(jointsBuf[17]);

            Vector3 palmCenter = wrist * 0.38f + (idxMcp + litMcp) * 0.31f;
            Vector3 palmForward = (midMcp - wrist).normalized;
            Vector3 across = (idxMcp - litMcp).normalized;

            // Unity LH cross-product: verify outward palm normal for left vs right hand
            Vector3 palmNormal = isRight
                ? Vector3.Cross(palmForward, across).normalized
                : Vector3.Cross(across, palmForward).normalized;

            if (hand.GetJoint(XRHandJointID.Palm).TryGetPose(out Pose palmPose))
            {
                palmCenter = palmPose.position;
                // OpenXR Palm -Y points out of the palm surface in Unity XR Hands
                palmNormal = (-palmPose.up).normalized;
            }

            Vector3 vel = Vector3.zero;
            if (hasPrev && dt > 1e-4f)
            {
                vel = (palmCenter - prevPalm) / dt;
            }
            prevPalm = palmCenter;
            hasPrev = true;

            return new HandFrame21
            {
                Tracked = true,
                IsRight = isRight,
                Joints = jointsBuf,
                PalmCenter = new Float3(palmCenter.x, palmCenter.y, palmCenter.z),
                PalmNormal = new Float3(palmNormal.x, palmNormal.y, palmNormal.z),
                PalmForward = new Float3(palmForward.x, palmForward.y, palmForward.z),
                PalmVelocity = new Float3(vel.x, vel.y, vel.z)
            };
        }

        private void BuildHandRigs()
        {
            Shader sh = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            if (sh == null) return;
            _handMat = new Material(sh);
            _tipMat = new Material(sh);

            _leftRig = CreateRig("VirtualHand_Left");
            _rightRig = CreateRig("VirtualHand_Right");
        }

        private VirtualHandRig CreateRig(string name)
        {
            var root = new GameObject(name);
            root.transform.SetParent(transform, false);
            var rig = new VirtualHandRig
            {
                Root = root,
                JointVisuals = new Transform[21],
                BoneVisuals = new Transform[BonePairs.Length]
            };

            for (int i = 0; i < 21; i++)
            {
                bool isTip = i == 4 || i == 8 || i == 12 || i == 16 || i == 20;
                var sp = GameObject.CreatePrimitive(PrimitiveType.Sphere);
                Destroy(sp.GetComponent<Collider>());
                sp.transform.SetParent(root.transform, false);
                float r = i == 0 ? 0.018f : (isTip ? 0.011f : 0.012f);
                sp.transform.localScale = Vector3.one * r;
                sp.GetComponent<Renderer>().sharedMaterial = isTip ? _tipMat : _handMat;
                rig.JointVisuals[i] = sp.transform;
            }

            for (int i = 0; i < BonePairs.Length; i++)
            {
                var cyl = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
                Destroy(cyl.GetComponent<Collider>());
                cyl.transform.SetParent(root.transform, false);
                cyl.GetComponent<Renderer>().sharedMaterial = _handMat;
                rig.BoneVisuals[i] = cyl.transform;
            }

            root.SetActive(false);
            return rig;
        }

        private void UpdateRigVisuals(VirtualHandRig rig, in HandFrame21 hand)
        {
            if (rig == null || rig.Root == null) return;
            bool vis = showVirtualHands && hand.Tracked && hand.Joints != null && hand.Joints.Length >= 21;
            if (rig.Root.activeSelf != vis) rig.Root.SetActive(vis);
            if (!vis) return;

            for (int i = 0; i < 21; i++)
            {
                rig.JointVisuals[i].position = ToVec3(hand.Joints[i]);
            }

            for (int i = 0; i < BonePairs.Length; i++)
            {
                Vector3 a = ToVec3(hand.Joints[BonePairs[i].A]);
                Vector3 b = ToVec3(hand.Joints[BonePairs[i].B]);
                Vector3 diff = b - a;
                float len = diff.magnitude;
                if (len < 1e-4f) continue;
                Transform bt = rig.BoneVisuals[i];
                bt.position = (a + b) * 0.5f;
                bt.up = diff / len;
                bt.localScale = new Vector3(0.0085f, len * 0.5f, 0.0085f);
            }
        }

        private void ApplySkinMaterial()
        {
            if (_handMat == null || _tipMat == null) return;
            switch (skinMode)
            {
                case 1: // Frosted pearl-crystal
                    _handMat.color = new Color(0.82f, 0.90f, 0.98f, 1f);
                    _handMat.SetFloat("_Lit", 0.85f);
                    _tipMat.color = new Color(0.45f, 0.92f, 1.0f, 1f);
                    _tipMat.SetFloat("_Lit", 0.1f);
                    break;
                case 2: // Ghost hologram
                    _handMat.color = new Color(0.24f, 0.78f, 1.0f, 1f);
                    _handMat.SetFloat("_Lit", 0.0f);
                    _tipMat.color = new Color(1.0f, 0.82f, 0.36f, 1f);
                    _tipMat.SetFloat("_Lit", 0.0f);
                    break;
                default: // Titanium anodized space-gray + ice fingertips
                    _handMat.color = new Color(0.20f, 0.23f, 0.28f, 1f);
                    _handMat.SetFloat("_Lit", 1.0f);
                    _tipMat.color = new Color(0.58f, 0.84f, 1.0f, 1f);
                    _tipMat.SetFloat("_Lit", 0.2f);
                    break;
            }
        }

        private static void SetRigActive(VirtualHandRig rig, bool active)
        {
            if (rig != null && rig.Root != null && rig.Root.activeSelf != active)
                rig.Root.SetActive(active);
        }

        private static Vector3 ToVec3(Float3 v) => new Vector3(v.X, v.Y, v.Z);
    }
}
