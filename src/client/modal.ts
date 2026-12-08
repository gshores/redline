import { type RefObject, useEffect } from "react";

// A dialog over the editor takes focus as it opens and gives it back as it
// closes. Meanwhile the editor is inert, so Tab and screen readers can't
// wander around it behind the dialog. For that the dialog has to be put on
// the page outside the editor's root, with createPortal.
export function useModal(dialog: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const before = document.activeElement;
    const root = document.getElementById("root");
    if (root) root.inert = true;
    dialog.current?.focus();
    return () => {
      if (root) root.inert = false;
      if (before instanceof HTMLElement) before.focus();
    };
  }, [dialog]);
}
