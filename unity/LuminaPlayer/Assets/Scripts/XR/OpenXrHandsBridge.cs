using System;
using System.Collections.Generic;
using Lumina.Core;
using UnityEngine;
using UnityEngine.XR;
using UnityEngine.XR.Hands;

namespace Lumina.XR
{
    /// <summary>
    /// Bridges Unity OpenXR XRHandSubsystem (com.unity.xr.hands) to Lumina.Core.HandFrame21
    /// in WORLD SPACE (transformed through XrOriginRig so hands appear 1:1 right in front of the user's eyes),
    /// renders the EXACT Web rigged 25-joint 3D anatomical hand meshes (ar/vendor/hands/left.glb & right.glb)
    /// using Lumina/VirtualHand (1:1 port of ar/xr/objects/virtual-hand.js with Titanium / Frosted / Ghost skins),
    /// and exposes Web-parity bare-hand pinch & open-finger gating (ar/xr/premiere/input.js).
    /// </summary>
    public sealed class OpenXrHandsBridge : MonoBehaviour
    {
        public XrOriginRig xrOrigin;
        public bool showVirtualHands = true;
        public int skinMode; // 0=深空钛灰 (Titanium), 1=冰晶磨砂 (Frosted), 2=幽灵轮廓 (Ghost)

        public HandFrame21 LeftHand { get; private set; }
        public HandFrame21 RightHand { get; private set; }
        public bool AnyHandTracked => LeftHand.Tracked || RightHand.Tracked;
        public bool HandSubsystemRunning => _subsystem != null && _subsystem.running;

        // Bare-hand aim ray & Web-parity strict pinch/open hysteresis
        public bool HasHandAimRay { get; private set; }
        public bool ActiveAimIsLeftHand { get; private set; }
        public Vector3 HandAimOrigin { get; private set; }
        public Quaternion HandAimRotation { get; private set; } = Quaternion.identity;
        public bool HandPinchHeld { get; private set; }
        public bool HandPinchOpen { get; private set; } = true;
        public bool HandPinchPressed { get; private set; }
        public bool HandPinchReleased { get; private set; }
        public float HandPinchDistance { get; private set; } = 1f;
        public Vector3 HandAimVelocity { get; private set; }

        // Independent per-hand bare-hand pinch & 3D anchor (for ambidextrous Eye/Head-Gaze + Look-Pinch-Move)
        public bool LeftHandPinchHeld { get; private set; }
        public bool LeftHandPinchOpen { get; private set; } = true;
        public float LeftHandPinchDistance { get; private set; } = 1f;
        public Vector3 LeftHandPinchPos { get; private set; }
        public Vector3 LeftHandVelocity { get; private set; }

        public bool RightHandPinchHeld { get; private set; }
        public bool RightHandPinchOpen { get; private set; } = true;
        public float RightHandPinchDistance { get; private set; } = 1f;
        public Vector3 RightHandPinchPos { get; private set; }
        public Vector3 RightHandVelocity { get; private set; }

        public string ActiveSkinLabel => skinMode switch
        {
            1 => "冰晶磨砂 (Frosted)",
            2 => "幽灵轮廓 (Ghost)",
            _ => "深空钛灰 (Titanium)"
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

        // Diagonal Z-mirror S = diag(1, 1, -1) converts between glTF RH and Unity LH cleanly
        private static readonly Matrix4x4 MirrorZ = Matrix4x4.Scale(new Vector3(1f, 1f, -1f));
        private static readonly int IdBones = Shader.PropertyToID("_Bones");
        private static readonly int IdSkinMode = Shader.PropertyToID("_SkinMode");

        private sealed class SkinnedHandVisual
        {
            public GameObject Go;
            public WebHandProfile Profile;
            public Material Mat;
            public ComputeBuffer BonesBuffer;
            public Matrix4x4[] BonePalette = new Matrix4x4[25];
        }

        private readonly List<XRHandSubsystem> _subsystems = new List<XRHandSubsystem>();
        private XRHandSubsystem _subsystem;
        private readonly Float3[] _leftJoints = new Float3[21];
        private readonly Float3[] _rightJoints = new Float3[21];
        private readonly bool[] _leftJointValid = new bool[21];
        private readonly bool[] _rightJointValid = new bool[21];
        private Vector3 _prevLeftPalm, _prevRightPalm;
        private bool _hasPrevLeft, _hasPrevRight;
        private bool _loggedSubsystemStatus;
        private bool _prevPinchHeld;
        private bool _prevLeftPinchHeld;
        private bool _prevRightPinchHeld;
        private Vector3 _smoothedAimDir = Vector3.forward;
        private bool _hasSmoothedAim;

        private SkinnedHandVisual _leftVisual;
        private SkinnedHandVisual _rightVisual;

        private void Awake()
        {
            BuildWebSkinnedHands();
            ApplySkinMode();
        }

        private void OnDestroy()
        {
            DisposeVisual(ref _leftVisual);
            DisposeVisual(ref _rightVisual);
        }

        public void CycleSkin()
        {
            skinMode = (skinMode + 1) % 3;
            ApplySkinMode();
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
                HandPinchOpen = true;
                _prevPinchHeld = false;
                LeftHandPinchHeld = false;
                LeftHandPinchOpen = true;
                LeftHandPinchDistance = 1f;
                RightHandPinchHeld = false;
                RightHandPinchOpen = true;
                RightHandPinchDistance = 1f;
                _prevLeftPinchHeld = false;
                _prevRightPinchHeld = false;
                SetVisualActive(_leftVisual, false);
                SetVisualActive(_rightVisual, false);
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
                Debug.Log($"[Lumina.Hands] XRHandSubsystem found={_subsystem != null}, running={_subsystem != null && _subsystem.running}, xrOrigin={xrOrigin != null}, webGlbHands={_leftVisual != null && _rightVisual != null}");
            }

            if (_subsystem == null || !_subsystem.running)
            {
                LeftHand = default;
                RightHand = default;
                HandPinchHeld = false;
                HandPinchOpen = true;
                _prevPinchHeld = false;
                SetVisualActive(_leftVisual, false);
                SetVisualActive(_rightVisual, false);
                return;
            }

            LeftHand = ReadHand(_subsystem.leftHand, isRight: false, _leftJoints, _leftJointValid, ref _prevLeftPalm, ref _hasPrevLeft, dt);
            RightHand = ReadHand(_subsystem.rightHand, isRight: true, _rightJoints, _rightJointValid, ref _prevRightPalm, ref _hasPrevRight, dt);

            UpdateBareHandAimAndPinch(dt);
            UpdateSkinnedHand(_leftVisual, _subsystem.leftHand, LeftHand.Tracked);
            UpdateSkinnedHand(_rightVisual, _subsystem.rightHand, RightHand.Tracked);
        }

        private static bool IsCoreHandJoint(int idx) =>
            idx == 0 || idx == 4 || idx == 5 || idx == 8 || idx == 9 || idx == 12;

        private HandFrame21 ReadHand(XRHand hand, bool isRight, Float3[] jointsBuf, bool[] jointValidBuf,
            ref Vector3 prevPalm, ref bool hasPrev, float dt)
        {
            if (!hand.isTracked)
            {
                hasPrev = false;
                Array.Clear(jointValidBuf, 0, jointValidBuf.Length);
                return default;
            }

            // On PICO optical hand tracking, peripheral joints (e.g. ring/little tips) can briefly occlude
            // when both hands touch in an X-Ray ring or Joined Palms pose. Require core anchor joints to track
            // and gracefully retain/interpolate occluded peripheral joints instead of dropping the whole hand.
            for (int i = 0; i < 21; i++)
            {
                var joint = hand.GetJoint(Map21[i]);
                if (joint.TryGetPose(out Pose pose))
                {
                    Vector3 p = xrOrigin != null
                        ? xrOrigin.TransformPointFromTrackingSpace(pose.position)
                        : pose.position;
                    jointsBuf[i] = new Float3(p.x, p.y, p.z);
                    jointValidBuf[i] = true;
                }
                else
                {
                    if (IsCoreHandJoint(i))
                    {
                        hasPrev = false;
                        return default;
                    }
                    if (!jointValidBuf[i])
                    {
                        int fallbackIdx = (i == 1 || i == 5 || i == 9 || i == 13 || i == 17) ? 0 : Math.Max(0, i - 1);
                        jointsBuf[i] = jointsBuf[fallbackIdx];
                    }
                }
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
            EvaluateSingleHandPinch(LeftHand, ref _prevLeftPinchHeld, out bool lHeld, out bool lOpen, out float lDist, out Vector3 lPos, out Vector3 lVel);
            LeftHandPinchHeld = lHeld;
            LeftHandPinchOpen = lOpen;
            LeftHandPinchDistance = lDist;
            LeftHandPinchPos = lPos;
            LeftHandVelocity = lVel;

            EvaluateSingleHandPinch(RightHand, ref _prevRightPinchHeld, out bool rHeld, out bool rOpen, out float rDist, out Vector3 rPos, out Vector3 rVel);
            RightHandPinchHeld = rHeld;
            RightHandPinchOpen = rOpen;
            RightHandPinchDistance = rDist;
            RightHandPinchPos = rPos;
            RightHandVelocity = rVel;

            HandFrame21 primary = RightHand.Tracked ? RightHand : (LeftHand.Tracked ? LeftHand : default);
            if (!primary.Tracked || primary.Joints == null || primary.Joints.Length < 21)
            {
                HandPinchHeld = false;
                HandPinchOpen = true;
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
            Vector3 middleTip = ToVec3(primary.Joints[12]);
            Vector3 indexMcp = ToVec3(primary.Joints[5]);
            Vector3 pinchMid = (thumbTip + indexTip) * 0.5f;

            float spread = Vector3.Distance(thumbTip, indexTip);
            float middle = Vector3.Distance(thumbTip, middleTip);
            HandPinchDistance = spread;

            // Exact Web ar/xr/premiere/input.js pinch/open gating:
            // - Avoid mistaking thumb-middle snap contact for a UI pinch!
            // - Open requires spread > 0.038m && middle > 0.031m
            // - Pinch requires deliberate fingertip touch spread < 0.022m && !middleContact
            bool middleContact = middle <= 0.024f && spread >= 0.020f && spread >= middle + 0.004f;
            bool down = spread < 0.022f && !middleContact;
            bool open = spread > 0.038f && middle > 0.031f;

            bool pinched = down || (_prevPinchHeld && !open);
            HandPinchPressed = pinched && !_prevPinchHeld;
            HandPinchReleased = !pinched && _prevPinchHeld;
            HandPinchHeld = pinched;
            HandPinchOpen = open;
            _prevPinchHeld = pinched;

            Vector3 shoulderOrigin = Camera.main != null
                ? Camera.main.transform.position
                  - Vector3.up * 0.19f
                  + Camera.main.transform.right * (primary.IsRight ? 0.17f : -0.17f)
                : indexMcp - Vector3.forward * 0.35f;

            Vector3 rawDir = pinchMid - shoulderOrigin;
            if (rawDir.sqrMagnitude < 1e-4f) rawDir = ToVec3(primary.PalmForward);
            rawDir.Normalize();

            if (!_hasSmoothedAim)
            {
                _smoothedAimDir = rawDir;
                _hasSmoothedAim = true;
            }
            else
            {
                float smoothRate = spread < 0.045f ? 5.0f : 18f;
                float alpha = 1f - Mathf.Exp(-dt * smoothRate);
                _smoothedAimDir = Vector3.Slerp(_smoothedAimDir, rawDir, alpha).normalized;
            }

            HasHandAimRay = true;
            HandAimOrigin = pinchMid;
            HandAimRotation = Quaternion.LookRotation(_smoothedAimDir, Vector3.up);
            HandAimVelocity = ToVec3(primary.PalmVelocity);
        }

        private static void EvaluateSingleHandPinch(
            in HandFrame21 hand,
            ref bool prevHeld,
            out bool held,
            out bool open,
            out float spread,
            out Vector3 pinchPos,
            out Vector3 velocity)
        {
            if (!hand.Tracked || hand.Joints == null || hand.Joints.Length < 21)
            {
                held = false;
                open = true;
                spread = 1f;
                pinchPos = Vector3.zero;
                velocity = Vector3.zero;
                prevHeld = false;
                return;
            }

            Vector3 thumbTip = ToVec3(hand.Joints[4]);
            Vector3 indexTip = ToVec3(hand.Joints[8]);
            Vector3 middleTip = ToVec3(hand.Joints[12]);
            pinchPos = (thumbTip + indexTip) * 0.5f;
            velocity = ToVec3(hand.PalmVelocity);
            spread = Vector3.Distance(thumbTip, indexTip);
            float middle = Vector3.Distance(thumbTip, middleTip);

            bool middleContact = middle <= 0.024f && spread >= 0.020f && spread >= middle + 0.004f;
            bool down = spread < 0.022f && !middleContact;
            open = spread > 0.038f && middle > 0.031f;
            held = down || (prevHeld && !open);
            prevHeld = held;
        }

        private void BuildWebSkinnedHands()
        {
            Shader handSh = Shader.Find("Lumina/VirtualHand");
            if (handSh == null)
            {
                Debug.LogWarning("[Lumina.Hands] Lumina/VirtualHand shader not found.");
                return;
            }

            _leftVisual = CreateSkinnedVisual("left", handSh);
            _rightVisual = CreateSkinnedVisual("right", handSh);
        }

        private SkinnedHandVisual CreateSkinnedVisual(string side, Shader sh)
        {
            WebHandProfile profile = WebHandMeshLoader.LoadFromResources(side);
            if (profile == null || profile.Mesh == null) return null;

            var go = new GameObject($"WebVirtualHand_{side}");
            go.transform.SetParent(transform, false);
            go.transform.SetPositionAndRotation(Vector3.zero, Quaternion.identity);
            var mat = new Material(sh);
            var bonesBuf = new ComputeBuffer(25, 64);
            var initMats = new Matrix4x4[25];
            for (int i = 0; i < 25; i++) initMats[i] = Matrix4x4.identity;
            bonesBuf.SetData(initMats);
            mat.SetBuffer(IdBones, bonesBuf);
            var mf = go.AddComponent<MeshFilter>();
            mf.sharedMesh = profile.Mesh;
            var mr = go.AddComponent<MeshRenderer>();
            mr.sharedMaterial = mat;
            mr.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            mr.receiveShadows = false;
            go.SetActive(false);

            return new SkinnedHandVisual { Go = go, Profile = profile, Mat = mat, BonesBuffer = bonesBuf };
        }

        private void UpdateSkinnedHand(SkinnedHandVisual vis, XRHand xrHand, bool tracked)
        {
            if (vis == null || vis.Go == null) return;
            bool active = showVirtualHands && tracked && xrHand.isTracked;
            SetVisualActive(vis, active);
            if (!active) return;

            var order = vis.Profile.JointOrder;
            var ibms = vis.Profile.InverseBindMatrices;
            int count = Mathf.Min(25, order.Length);
            bool anyValid = false;

            for (int i = 0; i < count; i++)
            {
                var j = xrHand.GetJoint(order[i]);
                if (!j.TryGetPose(out Pose pose))
                {
                    vis.BonePalette[i] = Matrix4x4.identity;
                    continue;
                }

                Vector3 worldPos = xrOrigin != null
                    ? xrOrigin.TransformPointFromTrackingSpace(pose.position)
                    : pose.position;
                Quaternion worldRot = xrOrigin != null
                    ? xrOrigin.TransformRotationFromTrackingSpace(pose.rotation)
                    : pose.rotation;

                // Convert Unity LH world joint matrix -> glTF RH, multiply by glTF RH IBM, then mirror Z -> Unity LH world!
                // Result: vertex_world_unity = MirrorZ * (M_rh * IBM) * vertex_rh_local
                Matrix4x4 mUnity = Matrix4x4.TRS(worldPos, worldRot, Vector3.one);
                Matrix4x4 mRh = MirrorZ * mUnity * MirrorZ;
                vis.BonePalette[i] = MirrorZ * (mRh * ibms[i]);
                anyValid = true;
            }

            if (!anyValid)
            {
                SetVisualActive(vis, false);
                return;
            }

            // Keep mesh transform at world origin since _Bones already transforms directly into Unity world space.
            // Each hand owns an isolated ComputeBuffer so Vulkan SRP Batcher never aliases left & right bones.
            vis.Go.transform.SetPositionAndRotation(Vector3.zero, Quaternion.identity);
            if (vis.BonesBuffer != null)
            {
                vis.BonesBuffer.SetData(vis.BonePalette);
                vis.Mat.SetBuffer(IdBones, vis.BonesBuffer);
            }
        }

        private void ApplySkinMode()
        {
            if (_leftVisual?.Mat != null) _leftVisual.Mat.SetFloat(IdSkinMode, skinMode);
            if (_rightVisual?.Mat != null) _rightVisual.Mat.SetFloat(IdSkinMode, skinMode);
        }

        private static void SetVisualActive(SkinnedHandVisual vis, bool active)
        {
            if (vis != null && vis.Go != null && vis.Go.activeSelf != active)
                vis.Go.SetActive(active);
        }

        private static void DisposeVisual(ref SkinnedHandVisual vis)
        {
            if (vis == null) return;
            vis.BonesBuffer?.Release();
            vis.BonesBuffer = null;
            if (vis.Mat != null) Destroy(vis.Mat);
            if (vis.Profile?.Mesh != null) Destroy(vis.Profile.Mesh);
            if (vis.Go != null) Destroy(vis.Go);
            vis = null;
        }

        private static Vector3 ToVec3(Float3 v) => new Vector3(v.X, v.Y, v.Z);
    }
}
