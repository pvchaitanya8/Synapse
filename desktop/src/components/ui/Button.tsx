import { type CSSProperties, type ButtonHTMLAttributes } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
}

export const Button = ({ 
  variant = 'primary', 
  size = 'md', 
  className = '', 
  children, 
  style,
  ...props 
}: ButtonProps) => {
  const getVariantClass = () => {
    if (variant === 'primary') return 'btn-primary';
    if (variant === 'ghost') return 'btn-ghost';
    return ''; // danger handled via inline style
  };

  const dangerStyle = variant === 'danger' ? {
    background: 'var(--color-danger)',
    color: 'var(--text-primary)',
    border: 'none',
    borderRadius: 'var(--radius-pill)',
    padding: '8px 20px',
    cursor: 'pointer',
    fontFamily: 'var(--font-ui)',
    transition: 'var(--transition-fast)'
  } : {};

  const sizeStyles: Record<string, CSSProperties> = {
    sm: { height: '32px', padding: '0 16px', fontSize: 'var(--text-sm)' },
    md: { height: '40px', padding: '0 20px', fontSize: 'var(--text-base)' },
    lg: { height: '48px', padding: '0 24px', fontSize: 'var(--text-lg)' }
  };

  return (
    <button 
      className={`${getVariantClass()} ${className}`.trim()}
      style={{ ...dangerStyle, ...sizeStyles[size], ...style }}
      {...props}
    >
      {children}
    </button>
  );
};
