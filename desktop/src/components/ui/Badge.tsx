import React from 'react';

export interface BadgeProps {
  variant?: 'success' | 'warning' | 'error' | 'info';
  children: React.ReactNode;
}

export const Badge: React.FC<BadgeProps> = ({ variant = 'info', children }) => {
  const dotColors = {
    success: 'var(--color-success)',
    warning: 'var(--color-warning)',
    error: 'var(--color-danger)',
    info: 'var(--accent-blue-bright)'
  };

  return (
    <div style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: '6px',
      padding: '4px 8px',
      borderRadius: 'var(--radius-pill)',
      background: 'var(--bg-surface-2)',
      border: 'var(--border-subtle)',
      fontSize: 'var(--text-sm)',
      color: 'var(--text-primary)'
    }}>
      <div style={{
        width: '6px',
        height: '6px',
        borderRadius: '50%',
        backgroundColor: dotColors[variant]
      }} />
      {children}
    </div>
  );
};
