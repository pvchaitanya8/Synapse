import React, { useEffect, useRef, useCallback } from 'react';

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg';
  /** Accessible label for the dialog. Falls back to title string if title is a string. */
  ariaLabel?: string;
}

const MODAL_TITLE_ID = 'modal-dialog-title';

export const Modal: React.FC<ModalProps> = ({ isOpen, onClose, title, children, size = 'md', ariaLabel }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Prefer aria-labelledby when a title element is rendered; fall back to aria-label
  const hasRenderedTitle = title !== undefined && title !== null;
  const computedAriaLabel = !hasRenderedTitle ? (ariaLabel ?? undefined) : undefined;
  const computedAriaLabelledBy = hasRenderedTitle ? MODAL_TITLE_ID : undefined;

  // Focus management: save previous focus on open, restore on close
  useEffect(() => {
    if (isOpen) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      requestAnimationFrame(() => {
        dialogRef.current?.focus();
      });
    } else if (previousFocusRef.current) {
      previousFocusRef.current.focus();
      previousFocusRef.current = null;
    }
  }, [isOpen]);

  // Focus trap + Escape handler
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }

      if (e.key === 'Tab') {
        const dialog = dialogRef.current;
        if (!dialog) return;

        const focusableElements = dialog.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusableElements.length === 0) {
          e.preventDefault();
          return;
        }

        const firstFocusable = focusableElements[0];
        const lastFocusable = focusableElements[focusableElements.length - 1];

        if (e.shiftKey) {
          if (document.activeElement === firstFocusable) {
            e.preventDefault();
            lastFocusable.focus();
          }
        } else {
          if (document.activeElement === lastFocusable) {
            e.preventDefault();
            firstFocusable.focus();
          }
        }
      }
    },
    [onClose]
  );

  if (!isOpen) return null;

  const sizes = {
    sm: '400px',
    md: '600px',
    lg: '800px'
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'var(--overlay-backdrop)',
        zIndex: 50,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={computedAriaLabel}
        aria-labelledby={computedAriaLabelledBy}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        style={{
          backgroundColor: 'var(--bg-surface-1)',
          border: 'var(--border-panel)',
          borderRadius: 'var(--radius-card)',
          boxShadow: 'var(--glow-panel)',
          width: '100%',
          maxWidth: sizes[size],
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
          outline: 'none'
        }}
      >
        <button 
          onClick={onClose}
          aria-label="Close dialog"
          style={{
            position: 'absolute',
            top: '16px',
            right: '16px',
            background: 'transparent',
            border: 'none',
            color: 'var(--text-secondary)',
            cursor: 'pointer',
            fontSize: '18px'
          }}
        >
          ✕
        </button>
        {title && (
          <div
            id={MODAL_TITLE_ID}
            style={{
              padding: '20px',
              borderBottom: 'var(--border-subtle)',
              fontSize: 'var(--text-lg)',
              fontWeight: 500
            }}
          >
            {title}
          </div>
        )}
        <div style={{
          padding: '20px',
          overflowY: 'auto'
        }}>
          {children}
        </div>
      </div>
    </div>
  );
};
