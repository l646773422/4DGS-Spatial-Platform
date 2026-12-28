using System.Collections.Generic;
using Lumina.Core;
using UnityEngine;
using UnityEngine.XR;
using UnityEngine.XR.Hands;

namespace Lumina.XR
{
    /// <summary>
    /// Bridges Unity OpenXR XRHandSubsystem (com.unity.xr.hands) to Lumina.Core.HandFrame21
    /// in WORLD SPACE (transformed through XrOriginRig so hands appear 1:1 right in front of the user's eyes!),
    /// renders sleek articulated Virtual Hands with 3 skins (Titanium / Frosted / Ghost),
    /// and exposes a stabilized bare-hand Pinch Aim Ray so Cinema/Dock/Plaque/Console work with hands alone.
    /// </summary>
    public sealed class OpenXrHandsBridge : MonoBehaviour
    {
        public XrOriginRig xrOrigin;
        public bool showVirtualHands = true;
        public int skinMode; // 0=Titanium, 1=Frosted, 2=Ghost

        public HandFrame21 LeftHand { get; private set; }
        public HandFrame21 RightHand { get; private set; }
        public bool AnyHandTracked => LeftHand.Tracked || RightHand.Tracked;
        public bool HandSubsystemRunning => _subsystem != null && _subsystem.running;

        // Bare-hand aim ray & pinch edge detection (for controller-free PICO UI & interaction)
        public bool HasHandAimRay { get; private set; }
        public bool ActiveAimIsLeftHand { get; private set; }
        public Vector3 HandAimOrigin { get; private set; }
        public Quaternion HandAimRotation { get; private set; } = Quaternion.identity;
        public bool HandPinchHeld { get; private set; }
        public bool HandPinchPressed { get; private set; }
        public bool HandPinchReleased { get; private set; }
        public float HandPinchDistance { get; private set; } = 1f;
        public Vector3 HandAimVelocity { get; private set; }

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

        private static readonly (int A, int B, float Radius)[] BonePairs =
        {
            (0,1,0.0115f),(1,2,0.0105f),(2,3,0.0092f),(3,4,0.0078f),
            (0,5,0.0115f),(5,6,0.0096f),(6,7,0.0082f),(7,8,0.0070f),
            (0,9,0.0118f),(9,10,0.0098f),(10,11,0.0084f),(11,12,0.0072f),
            (0,13,0.0110f),(13,14,0.0092f),(14,15,0.0080f),(15,16,0.0068f),
            (0,17,0.0100f),(17,18,0.0084f),(18,19,0.0072f),(19,20,0.0062f),
            (5,9,0.0108f),(9,13,0.0104f),(13,17,0.0096f)
        };

        private sealed class VirtualHandRig
        {
            public GameObject Root;
            public Transform[] JointVisuals;
            public Transform[] BoneVisuals;
            public Transform PalmPlate;
            public Transform PinchOrb;
        }

        private readonly List<XRHandSubsystem> _subsystems = new List<XRHandSubsystem>();
        private XRHandSubsystem _subsystem;
        private readonly Float3[] _leftJoints = new Float3[21];
        private readonly Float3[] _rightJoints = new Float3[21];
        private Vector3 _prevLeftPalm, _prevRightPalm;
        private bool _hasPrevLeft, _hasPrevRight;
        private bool _loggedSubsystemStatus;
        private bool _prevPinchHeld;
        private Vector3 _smoothedAimDir = Vector3.forward;
        private bool _hasSmoothedAim;

        private VirtualHandRig _leftRig, _rightRig;
        private Material _handMat;
        private Material _tipMat;
        private Material _pinchMat;

        private void Awake()
        {
            BuildHandRigs();
            ApplySkinMaterial();
        }

        private void OnDestroy()
        {
            if (_handMat != null) Destroy(_handMat);
            if (_tipMat != null) Destroy(_tipMat);
            if (_pinchMat != null) Destroy(_pinchMat);
        }

        public void CycleSkin()
        {
            skinMode = (skinMode + 1) % 3;
            ApplySkinMaterial();
            Debug.Log($"[Lumina.Hands] Virtual Hand skin -> {ActiveSkinLabel}");
        }

        public void PollHands(float dt)
        {
            HasHandAimRay = false;
            HandPinchPressed = false;
            HandPinchReleased = false;

            if (!XRSettings.isDeviceActive)
            {
                LeftHand = default;
                RightHand = default;
                HandPinchHeld = false;
                _prevPinchHeld = false;
                SetRigActive(_leftRig, false);
                SetRigActive(_rightRig, false);
                return;
            }

            if (xrOrigin == null)
                xrOrigin = FindFirstObjectByType<XrOriginRig>();

            if (_subsystem == null || !_subsystem.running)
            {
                _subsystems.Clear();
                SubsystemManager.GetSubsystems(_subsystems);
                _subsystem = _subsystems.Count > 0 ? _subsystems[0] : null;
                if (_subsystem != null && !_subsystem.running)
                {
                    _subsystem.Start();
                }
            }

            if (!_loggedSubsystemStatus)
            {
                _loggedSubsystemStatus = true;
                Debug.Log($"[Lumina.Hands] XRHandSubsystem found={_subsystem != null}, running={_subsystem != null && _subsystem.running}, xrOrigin={xrOrigin != null}");
            }

            if (_subsystem == null || !_subsystem.running)
            {
                LeftHand = default;
                RightHand = default;
                HandPinchHeld = false;
                _prevPinchHeld = false;
                SetRigActive(_leftRig, false);
                SetRigActive(_rightRig, false);
                return;
            }

            LeftHand = ReadHand(_subsystem.leftHand, isRight: false, _leftJoints, ref _prevLeftPalm, ref _hasPrevLeft, dt);
            RightHand = ReadHand(_subsystem.rightHand, isRight: true, _rightJoints, ref _prevRightPalm, ref _hasPrevRight, dt);

            UpdateBareHandAimAndPinch(dt);
            UpdateRigVisuals(_leftRig, LeftHand);
            UpdateRigVisuals(_rightRig, RightHand);
        }

        private HandFrame21 ReadHand(XRHand hand, bool isRight, Float3[] jointsBuf,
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
                Vector3 p = xrOrigin != null
                    ? xrOrigin.TransformPointFromTrackingSpace(pose.position)
                    : pose.position;
                jointsBuf[i] = new Float3(p.x, p.y, p.z);
            }

            Vector3 wrist = ToVec3(jointsBuf[0]);
            Vector3 idxMcp = ToVec3(jointsBuf[5]);
            Vector3 midMcp = ToVec3(jointsBuf[9]);
            Vector3 litMcp = ToVec3(jointsBuf[17]);

            Vector3 palmCenter = wrist * 0.38f + (idxMcp + litMcp) * 0.31f;
            Vector3 palmForward = (midMcp - wrist).normalized;
            Vector3 across = (idxMcp - litMcp).normalized;

            Vector3 palmNormal = isRight
                ? Vector3.Cross(palmForward, across).normalized
                : Vector3.Cross(across, palmForward).normalized;

            if (hand.GetJoint(XRHandJointID.Palm).TryGetPose(out Pose palmPose))
            {
                palmCenter = xrOrigin != null
                    ? xrOrigin.TransformPointFromTrackingSpace(palmPose.position)
                    : palmPose.position;
                Quaternion worldPalmRot = xrOrigin != null
                    ? xrOrigin.TransformRotationFromTrackingSpace(palmPose.rotation)
                    : palmPose.rotation;
                palmNormal = (-(worldPalmRot * Vector3.up)).normalized;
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

        private void UpdateBareHandAimAndPinch(float dt)
        {
            HandFrame21 primary = RightHand.Tracked ? RightHand : (LeftHand.Tracked ? LeftHand : default);
            if (!primary.Tracked || primary.Joints == null || primary.Joints.Length < 21)
            {
                HandPinchHeld = false;
                HandPinchReleased = _prevPinchHeld;
                HandPinchDistance = 1f;
                ActiveAimIsLeftHand = false;
                _prevPinchHeld = false;
                _hasSmoothedAim = false;
                return;
            }

            ActiveAimIsLeftHand = !primary.IsRight;
            Vector3 thumbTip = ToVec3(primary.Joints[4]);
            Vector3 indexTip = ToVec3(primary.Joints[8]);
            Vector3 indexMcp = ToVec3(primary.Joints[5]);
            Vector3 pinchMid = (thumbTip + indexTip) * 0.5f;
            float pinchDist = Vector3.Distance(thumbTip, indexTip);
            HandPinchDistance = pinchDist;

            // Generous hysteresis prevents missed clicks or jittery release during bare-hand pinch
            bool pinched = _prevPinchHeld ? (pinchDist < 0.040f) : (pinchDist < 0.028f);
            HandPinchPressed = pinched && !_prevPinchHeld;
            HandPinchReleased = !pinched && _prevPinchHeld;
            HandPinchHeld = pinched;
            _prevPinchHeld = pinched;

            // Natural shoulder-to-pinch ray (standard Quest/PICO/VisionOS ergonomic hand-ray aim)
            Vector3 shoulderOrigin = Camera.main != null
                ? Camera.main.transform.position
                  - Vector3.up * 0.19f
                  + Camera.main.transform.right * (primary.IsRight ? 0.17f : -0.17f)
                : indexMcp - Vector3.forward * 0.35f;

            Vector3 rawDir = (pinchMid - shoulderOrigin);
            if (rawDir.sqrMagnitude < 1e-4f) rawDir = ToVec3(primary.PalmForward);
            rawDir.Normalize();

            if (!_hasSmoothedAim)
            {
                _smoothedAimDir = rawDir;
                _hasSmoothedAim = true;
            }
            else
            {
                // Damp aim jitter as fingers close into a pinch so the reticle stays locked on target
                float smoothRate = pinchDist < 0.045f ? 5.5f : 18f;
                float alpha = 1f - Mathf.Exp(-dt * smoothRate);
                _smoothedAimDir = Vector3.Slerp(_smoothedAimDir, rawDir, alpha).normalized;
            }

            HasHandAimRay = true;
            HandAimOrigin = pinchMid;
            HandAimRotation = Quaternion.LookRotation(_smoothedAimDir, Vector3.up);
            HandAimVelocity = ToVec3(primary.PalmVelocity);
        }

        private void BuildHandRigs()
        {
            Shader sh = Shader.Find("Lumina/SimpleColor") ?? Shader.Find("Sprites/Default");
            if (sh == null) return;
            _handMat = new Material(sh);
            _tipMat = new Material(sh);
            _pinchMat = new Material(sh);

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
                float r = i == 0 ? 0.022f : (isTip ? 0.0115f : 0.0125f);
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

            // Sleek sculpted palm jewel plate
            var palm = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            palm.name = "PalmPlate";
            Destroy(palm.GetComponent<Collider>());
            palm.transform.SetParent(root.transform, false);
            palm.transform.localScale = new Vector3(0.056f, 0.0055f, 0.056f);
            palm.GetComponent<Renderer>().sharedMaterial = _handMat;
            rig.PalmPlate = palm.transform;

            // Tactile glowing pinch orb between thumb & index fingertips
            var orb = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            orb.name = "PinchOrb";
            Destroy(orb.GetComponent<Collider>());
            orb.transform.SetParent(root.transform, false);
            orb.transform.localScale = Vector3.one * 0.014f;
            orb.GetComponent<Renderer>().sharedMaterial = _pinchMat;
            orb.SetActive(false);
            rig.PinchOrb = orb.transform;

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
                float d = BonePairs[i].Radius;
                bt.localScale = new Vector3(d, len * 0.5f, d);
            }

            if (rig.PalmPlate != null)
            {
                Vector3 pc = ToVec3(hand.PalmCenter);
                Vector3 pn = ToVec3(hand.PalmNormal);
                if (pn.sqrMagnitude < 1e-4f) pn = Vector3.up;
                rig.PalmPlate.position = pc;
                rig.PalmPlate.up = pn;
            }

            if (rig.PinchOrb != null)
            {
                Vector3 thumb = ToVec3(hand.Joints[4]);
                Vector3 index = ToVec3(hand.Joints[8]);
                float dist = Vector3.Distance(thumb, index);
                bool showOrb = dist < 0.055f;
                if (rig.PinchOrb.gameObject.activeSelf != showOrb)
                    rig.PinchOrb.gameObject.SetActive(showOrb);
                if (showOrb)
                {
                    float closeness = Mathf.Clamp01(1f - (dist - 0.015f) / 0.04f);
                    rig.PinchOrb.position = (thumb + index) * 0.5f;
                    rig.PinchOrb.localScale = Vector3.one * Mathf.Lerp(0.008f, 0.022f, closeness);
                }
            }
        }

        private void ApplySkinMaterial()
        {
            if (_handMat == null || _tipMat == null) return;
            switch (skinMode)
            {
                case 1: // Frosted pearl-crystal
                    _handMat.color = new Color(0.84f, 0.91f, 0.98f, 1f);
                    _handMat.SetFloat("_Lit", 0.85f);
                    _tipMat.color = new Color(0.45f, 0.94f, 1.0f, 1f);
                    _tipMat.SetFloat("_Lit", 0.1f);
                    if (_pinchMat != null) { _pinchMat.color = new Color(1.0f, 0.88f, 0.45f, 1f); _pinchMat.SetFloat("_Lit", 0f); }
                    break;
                case 2: // Ghost hologram
                    _handMat.color = new Color(0.24f, 0.80f, 1.0f, 1f);
                    _handMat.SetFloat("_Lit", 0.0f);
                    _tipMat.color = new Color(1.0f, 0.82f, 0.36f, 1f);
                    _tipMat.SetFloat("_Lit", 0.0f);
                    if (_pinchMat != null) { _pinchMat.color = new Color(1.0f, 0.92f, 0.55f, 1f); _pinchMat.SetFloat("_Lit", 0f); }
                    break;
                default: // Champagne-gold & space-titanium anodized hands
                    _handMat.color = new Color(0.24f, 0.27f, 0.34f, 1f);
                    _handMat.SetFloat("_Lit", 1.0f);
                    _tipMat.color = new Color(0.95f, 0.78f, 0.46f, 1f);
                    _tipMat.SetFloat("_Lit", 0.15f);
                    if (_pinchMat != null) { _pinchMat.color = new Color(1.0f, 0.84f, 0.42f, 1f); _pinchMat.SetFloat("_Lit", 0f); }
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
