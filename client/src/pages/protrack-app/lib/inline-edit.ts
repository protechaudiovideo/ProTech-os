import type { HTMLAttributes } from "react";

// The field, Clear and Save are one editor. Save on leaving the group, never
// from a timer that can still hold an earlier draft after Clear or Escape.
export function packageEditHandlers(save: () => void, cancel: () => void): HTMLAttributes<HTMLDivElement> {
  return {
    onClick: event => event.stopPropagation(),
    onMouseDown: event => {
      // Safari can blur an input without transferring focus to the clicked button.
      if (event.target instanceof Element && event.target.closest("button")) event.preventDefault();
    },
    onBlur: event => {
      if (!event.currentTarget.contains(event.relatedTarget)) save();
    },
    onKeyDown: event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        cancel();
      } else if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        save();
      }
    },
  };
}
