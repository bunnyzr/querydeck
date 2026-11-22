import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/lib/cn";

interface ResizeHandleProps {
  orientation: "vertical" | "horizontal";
  label: string;
  onStart: () => void;
  onResize: (delta: number) => void;
  onEnd?: () => void;
  className?: string;
}

export function ResizeHandle({
  orientation,
  label,
  onStart,
  onResize,
  onEnd,
  className,
}: ResizeHandleProps) {
  const startPosition = useRef(0);
  const [dragging, setDragging] = useState(false);

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    startPosition.current = orientation === "vertical" ? event.clientX : event.clientY;
    document.body.style.userSelect = "none";
    setDragging(true);
    onStart();
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) {
      return;
    }

    const current = orientation === "vertical" ? event.clientX : event.clientY;
    onResize(current - startPosition.current);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) {
      return;
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    document.body.style.userSelect = "";
    setDragging(false);
    onEnd?.();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const decrease = orientation === "vertical" ? "ArrowLeft" : "ArrowUp";
    const increase = orientation === "vertical" ? "ArrowRight" : "ArrowDown";

    if (event.key !== decrease && event.key !== increase) {
      return;
    }

    event.preventDefault();
    onStart();
    onResize(event.key === decrease ? -16 : 16);
    onEnd?.();
  };

  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation={orientation}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onKeyDown={handleKeyDown}
      className={cn(
        "group relative z-10 shrink-0 touch-none focus-visible:bg-[var(--accent-soft)] focus-visible:outline-none",
        orientation === "vertical"
          ? "w-[5px] cursor-col-resize"
          : "h-[5px] cursor-row-resize",
        dragging && "bg-[var(--accent-line)]",
        className,
      )}
    >
      <div
        className={cn(
          "absolute bg-transparent transition-colors duration-100 group-hover:bg-[var(--accent-line)]",
          dragging && "bg-[var(--accent-line)]",
          orientation === "vertical"
            ? "inset-y-0 left-1/2 w-px -translate-x-1/2"
            : "inset-x-0 top-1/2 h-px -translate-y-1/2",
        )}
      />
    </div>
  );
}
