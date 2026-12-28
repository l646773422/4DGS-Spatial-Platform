using Lumina.Playback;
using UnityEngine;
using UnityEngine.UI;
using UnityEngine.XR;

namespace Lumina.Cinema
{
    /// <summary>
    /// Sleek VisionOS dark-obsidian + hairline-gold 3D floating Interaction Guide panel
    /// showing all VR bare-hand gestures and controller bindings cleanly.
    /// Toggleable anytime from Cinema Lobby Utility Bar ("交互指引") or StagePillV2 Dock ("指引").
    /// </summary>
    public sealed class InteractionGuideOverlay : MonoBehaviour
    {
        public bool IsOpen { get; private set; }
        public bool PointerOverGuide { get; private set; }

        private GameObject _root;
        private BoxCollider _closeCollider;
        private RawImage _closeBtnBg;
        private Texture2D _panelTex;
        private Texture2D _btnTex;
        private Texture2D _btnHoverTex;
        private bool _closeHovered;

        private void Awake()
        {
            BuildPanel();
        }

        private void OnDestroy()
        {
            if (_panelTex != null) Destroy(_panelTex);
            if (_btnTex != null) Destroy(_btnTex);
            if (_btnHoverTex != null) Destroy(_btnHoverTex);
        }

        public void SetOpen(bool open)
        {
            IsOpen = open;
            if (_root != null) _root.SetActive(open);
            if (!open) PointerOverGuide = false;
            else AnchorInFrontOfViewer();
        }

        public void Toggle() => SetOpen(!IsOpen);

        public void UpdateGuide(XrInputAdapter input)
        {
            PointerOverGuide = false;
            if (!IsOpen || _root == null) return;

            bool hasRay = TryGetPointerRay(input, out Ray ray);
            bool clicked = XRSettings.isDeviceActive ? input.RightTriggerPressed : input.DesktopLeftClickPressed;

            bool hitClose = hasRay && _closeCollider != null && _closeCollider.Raycast(ray, out _, 10f);
            PointerOverGuide = hitClose;

            if (hitClose != _closeHovered)
            {
                _closeHovered = hitClose;
                if (_closeBtnBg != null) _closeBtnBg.texture = hitClose ? _btnHoverTex : _btnTex;
            }

            if (clicked && hitClose)
            {
                SetOpen(false);
            }
        }

        private void AnchorInFrontOfViewer()
        {
            if (_root == null) return;
            if (Camera.main != null)
            {
                Transform cam = Camera.main.transform;
                Vector3 fwd = new Vector3(cam.forward.x, 0f, cam.forward.z);
                if (fwd.sqrMagnitude < 1e-4f) fwd = Vector3.forward;
                fwd.Normalize();
                float dist = XRSettings.isDeviceActive ? 1.55f : 1.85f;
                Vector3 pos = cam.position + fwd * dist;
                pos.y = Mathf.Clamp(cam.position.y - 0.04f, 0.95f, 1.80f);
                _root.transform.position = pos;
                _root.transform.rotation = Quaternion.LookRotation(fwd, Vector3.up);
            }
            else
            {
                _root.transform.position = new Vector3(0f, 1.48f, -2.5f);
                _root.transform.rotation = Quaternion.identity;
            }
        }

        private void BuildPanel()
        {
            const float wMeters = 1.24f;
            const float hMeters = 0.86f;
            const int pxW = 1240;
            const int pxH = 860;

            _panelTex = OpeningCeremonyController.CreateHairlineGlassCard(
                pxW, pxH,
                LuminaUiHelper.Hex(0x0B1221, 0.97f),
                LuminaUiHelper.Hex(0x050912, 0.99f),
                LuminaUiHelper.Hex(0xE8C88A, 0.84f), 34f, 3f);
            _btnTex = OpeningCeremonyController.CreateHairlineGlassCard(
                360, 84,
                LuminaUiHelper.Hex(0xF4D6A1, 0.22f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.14f),
                LuminaUiHelper.Hex(0xF4D6A1, 0.80f), 40f, 2.5f);
            _btnHoverTex = OpeningCeremonyController.CreateHairlineGlassCard(
                360, 84,
                LuminaUiHelper.Hex(0xF4D6A1, 0.88f),
                LuminaUiHelper.Hex(0xE2BC76, 0.88f),
                LuminaUiHelper.Hex(0xFFF6DF, 0.96f), 40f, 2.5f);

            _root = new GameObject("InteractionGuideOverlay", typeof(RectTransform), typeof(Canvas));
            _root.transform.SetParent(transform, false);
            var canvas = _root.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;
            canvas.overrideSorting = true;
            canvas.sortingOrder = 50;
            var rt = _root.GetComponent<RectTransform>();
            rt.sizeDelta = new Vector2(pxW, pxH);
            rt.localScale = Vector3.one * (wMeters / pxW);

            LuminaUiHelper.AddUiRawImage(_root.transform, "Bg", _panelTex, Color.white,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero);

            LuminaUiHelper.AddUiText(_root.transform, "Eyebrow", "L U M I N A   ·   X R   交 互 指 引", 24,
                LuminaUiHelper.Hex(0xDFC187), TextAnchor.MiddleCenter,
                new Vector2(0.06f, 0.87f), new Vector2(0.94f, 0.94f), Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiText(_root.transform, "Title", "裸手手势与手柄操作指南", 46,
                LuminaUiHelper.Hex(0xFFFAF0), TextAnchor.MiddleCenter,
                new Vector2(0.06f, 0.77f), new Vector2(0.94f, 0.87f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            (string gesture, string desc)[] rows =
            {
                ("指向 + 拇食指捏合 / 右扳机", "选择影院海报 · 点击控场浮条 · 翻转画册 · 抓取道具"),
                ("拇指与中指打响指 / 键盘 S", "候场时启幕开演 · 演出中再次打响指回到候场"),
                ("低头看脚下 / 左掌心朝上捏合", "呼出或收起星穹控场浮条（暂停 / 跳序章 / 换场 / 归位）"),
                ("双手拇食指成环 / 左扳机", "魔术透视镜 · 实时解构 4DGS 高斯核与深度层"),
                ("双掌胸前合捧 / 左握键", "掌上舞者 · 将舞台舞者缩放到掌心近距离观赏"),
                ("右手虚握牵引 / 左右摇杆", "隔空移动旋转舞者 · VR 中 6DoF 自由走动与转向"),
                ("双掌胸前拉开 / 按维度操作台", "无缝切换沉浸 VR 星穹舞台 ↔ 现实穿透 MR 模式")
            };

            float topY = 0.72f;
            float rowH = 0.075f;
            for (int i = 0; i < rows.Length; i++)
            {
                float y1 = topY - i * rowH;
                float y0 = y1 - rowH * 0.86f;
                LuminaUiHelper.AddUiText(_root.transform, $"G_{i}", "✦  " + rows[i].gesture, 27,
                    LuminaUiHelper.Hex(0xF6D99C), TextAnchor.MiddleLeft,
                    new Vector2(0.06f, y0), new Vector2(0.45f, y1), Vector2.zero, Vector2.zero, FontStyle.Bold);
                LuminaUiHelper.AddUiText(_root.transform, $"D_{i}", rows[i].desc, 25,
                    LuminaUiHelper.Hex(0xDDE6F2), TextAnchor.MiddleLeft,
                    new Vector2(0.46f, y0), new Vector2(0.94f, y1), Vector2.zero, Vector2.zero);
            }

            // Bottom dismiss button
            _closeBtnBg = LuminaUiHelper.AddUiRawImage(_root.transform, "CloseBtn", _btnTex, Color.white,
                new Vector2(0.35f, 0.045f), new Vector2(0.65f, 0.145f), Vector2.zero, Vector2.zero);
            LuminaUiHelper.AddUiText(_root.transform, "CloseLbl", "我知道了 · 关闭指引", 30,
                LuminaUiHelper.Hex(0xFFF6DF), TextAnchor.MiddleCenter,
                new Vector2(0.35f, 0.045f), new Vector2(0.65f, 0.145f), Vector2.zero, Vector2.zero, FontStyle.Bold);

            var hitGo = new GameObject("GuideCloseHit");
            hitGo.transform.SetParent(_root.transform, false);
            hitGo.transform.localPosition = new Vector3(0f, -pxH * 0.405f, 0f);
            _closeCollider = hitGo.AddComponent<BoxCollider>();
            _closeCollider.size = new Vector3(pxW * 0.34f, pxH * 0.14f, 40f);

            _root.SetActive(false);
        }

        private static bool TryGetPointerRay(XrInputAdapter input, out Ray ray)
        {
            if (XRSettings.isDeviceActive && input.HasRightController)
            {
                ray = new Ray(input.RightControllerPos, input.RightControllerRot * Vector3.forward);
                return true;
            }
            if (Camera.main != null)
            {
                ray = Camera.main.ScreenPointToRay(input.DesktopPointerScreenPos);
                return true;
            }
            ray = default;
            return false;
        }
    }
}
