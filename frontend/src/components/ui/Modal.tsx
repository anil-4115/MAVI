import { useEffect, useRef, type ReactNode } from "react";

interface ModalProps {
  open: boolean;
  title: string;
  /** Rendered under the title; keep short — forms live in the body. */
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
}

/**
 * Shared modal shell for non-destructive forms (create/edit). Reuses the
 * existing `.dialog-backdrop`/`.dialog` tokens and mirrors ConfirmDialog's
 * accessibility behaviour: focus moves into the dialog, Escape closes it, the
 * backdrop click closes it, and focus returns to whatever opened the modal.
 *
 * Unlike ConfirmDialog (a short confirmation), this hosts a form, so the
 * open/close effect deliberately depends on `open` only and reads `onClose`
 * through a ref — otherwise every keystroke re-runs the effect and yanks focus
 * out of the field being typed into.
 *
 * Destructive confirmations should keep using ConfirmDialog (typed keyword
 * support, danger tone) instead of this component.
 */
export function Modal({ open, title, description, children, footer, onClose }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const timer = window.setTimeout(() => {
      dialogRef.current?.focus();
    }, 0);
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const titleId = "modal-title";

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onCloseRef.current();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="dialog dialog--form"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <h2 className="dialog__title" id={titleId}>
          {title}
        </h2>
        {description && <p className="dialog__message">{description}</p>}
        <div className="dialog__body">{children}</div>
        {footer && <div className="dialog__actions">{footer}</div>}
      </div>
    </div>
  );
}
