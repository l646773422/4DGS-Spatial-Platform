namespace Lumina.Core
{
    public enum PointerHandSide
    {
        None = 0,
        Right = 1,
        Left = 2,
        DesktopMouse = 3
    }

    public readonly struct PointerArbitrationInput
    {
        public readonly bool IsXrActive;
        public readonly bool HasRightRay;
        public readonly bool RightIsBareHand;
        public readonly bool RightPressed;
        public readonly bool RightHeld;
        public readonly bool RightHitUi;
        public readonly float RightHitDistance;

        public readonly bool HasLeftRay;
        public readonly bool LeftPressed;
        public readonly bool LeftHeld;
        public readonly bool LeftHitUi;
        public readonly float LeftHitDistance;

        public readonly bool HasDesktopMouse;
        public readonly bool DesktopPressed;

        public PointerArbitrationInput(
            bool isXrActive,
            bool hasRightRay,
            bool rightIsBareHand,
            bool rightPressed,
            bool rightHeld,
            bool rightHitUi,
            float rightHitDistance,
            bool hasLeftRay,
            bool leftPressed,
            bool leftHeld,
            bool leftHitUi,
            float leftHitDistance,
            bool hasDesktopMouse = false,
            bool desktopPressed = false)
        {
            IsXrActive = isXrActive;
            HasRightRay = hasRightRay;
            RightIsBareHand = rightIsBareHand;
            RightPressed = rightPressed;
            RightHeld = rightHeld;
            RightHitUi = rightHitUi;
            RightHitDistance = rightHitDistance;
            HasLeftRay = hasLeftRay;
            LeftPressed = leftPressed;
            LeftHeld = leftHeld;
            LeftHitUi = leftHitUi;
            LeftHitDistance = leftHitDistance;
            HasDesktopMouse = hasDesktopMouse;
            DesktopPressed = desktopPressed;
        }
    }

    public readonly struct PointerArbitrationResult
    {
        public readonly PointerHandSide ActiveSide;
        public readonly bool Clicked;
        public readonly bool ShowRightVisual;
        public readonly bool ShowLeftVisual;

        public PointerArbitrationResult(PointerHandSide activeSide, bool clicked, bool showRightVisual, bool showLeftVisual)
        {
            ActiveSide = activeSide;
            Clicked = clicked;
            ShowRightVisual = showRightVisual;
            ShowLeftVisual = showLeftVisual;
        }
    }

    /// <summary>
    /// Ambidextrous XR pointer arbitration between Right controller/bare-hand ray and Left controller ray:
    /// - Pressing Left or Right trigger immediately grants dominance to that hand without breaking the other ray.
    /// - When neither is pressed, any ray hitting a UI/prop collider wins; ties favor last-active dominant hand.
    /// - Bare-hand mode disables physical left-controller visual to prevent stale ghost beams on PICO.
    /// </summary>
    public sealed class PointerRayArbitrator
    {
        public PointerHandSide DominantHand { get; private set; } = PointerHandSide.Right;

        public void Reset()
        {
            DominantHand = PointerHandSide.Right;
        }

        public PointerArbitrationResult Resolve(in PointerArbitrationInput input)
        {
            if (!input.IsXrActive)
            {
                return new PointerArbitrationResult(
                    input.HasDesktopMouse ? PointerHandSide.DesktopMouse : PointerHandSide.None,
                    input.HasDesktopMouse && input.DesktopPressed,
                    false,
                    false);
            }

            bool leftAvailable = input.HasLeftRay && !input.RightIsBareHand;
            bool rightAvailable = input.HasRightRay;

            if (leftAvailable && input.LeftPressed && !input.RightPressed)
                DominantHand = PointerHandSide.Left;
            else if (rightAvailable && input.RightPressed)
                DominantHand = PointerHandSide.Right;

            // Active click resolution
            if (leftAvailable && input.LeftPressed && input.LeftHitUi)
            {
                return new PointerArbitrationResult(PointerHandSide.Left, true, rightAvailable, leftAvailable);
            }
            if (rightAvailable && input.RightPressed && input.RightHitUi)
            {
                return new PointerArbitrationResult(PointerHandSide.Right, true, rightAvailable, leftAvailable);
            }

            // Hover / hit resolution: prefer whichever hits UI, break ties by DominantHand
            if (leftAvailable && input.LeftHitUi && (!rightAvailable || !input.RightHitUi))
            {
                return new PointerArbitrationResult(PointerHandSide.Left, input.LeftPressed, rightAvailable, leftAvailable);
            }
            if (rightAvailable && input.RightHitUi && (!leftAvailable || !input.LeftHitUi))
            {
                return new PointerArbitrationResult(PointerHandSide.Right, input.RightPressed, rightAvailable, leftAvailable);
            }
            if (leftAvailable && rightAvailable && input.LeftHitUi && input.RightHitUi)
            {
                PointerHandSide chosen = DominantHand == PointerHandSide.Left ? PointerHandSide.Left : PointerHandSide.Right;
                bool clicked = chosen == PointerHandSide.Left ? input.LeftPressed : input.RightPressed;
                return new PointerArbitrationResult(chosen, clicked, rightAvailable, leftAvailable);
            }

            // Neither hit UI: fall back to dominant available hand
            if (DominantHand == PointerHandSide.Left && leftAvailable)
            {
                return new PointerArbitrationResult(PointerHandSide.Left, input.LeftPressed, rightAvailable, leftAvailable);
            }
            if (rightAvailable)
            {
                return new PointerArbitrationResult(PointerHandSide.Right, input.RightPressed, rightAvailable, leftAvailable);
            }
            if (leftAvailable)
            {
                return new PointerArbitrationResult(PointerHandSide.Left, input.LeftPressed, false, true);
            }

            return new PointerArbitrationResult(PointerHandSide.None, false, false, false);
        }
    }
}
