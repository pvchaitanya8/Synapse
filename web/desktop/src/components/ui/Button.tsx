import { type CSSProperties, type ComponentPropsWithRef } from 'react';

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: 'primary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
}

export const Button = ({ 
  variant = 'primary', 
  size = 'md', 
  className = '', 
  children, 
  style,
  type = 'button',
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
    borderRadius: 'var(--radius-control)',
    padding: '8px 20px',
    cursor: 'pointer',
    fontFamily: 'var(--font-ui)'
  } : {};

  const sizeStyles: Record<string, CSSProperties> = {
    sm: { height: '32px', padding: '0 16px', fontSize: 'var(--text-sm)' },
    md: { height: '40px', padding: '0 20px', fontSize: 'var(--text-base)' },
    lg: { height: '48px', padding: '0 24px', fontSize: 'var(--text-lg)' }
  };

  return (
    <button 
      type={type}
      className={`synapse-button ${getVariantClass()} ${className}`.trim()}
      style={{ ...dangerStyle, ...sizeStyles[size], ...style,
        opacity: props.disabled ? 'var(--control-disabled-opacity)' : 1,
        cursor: props.disabled ? 'not-allowed' : 'pointer' }}
      {...props}
    >
      {children}
    </button>
  );
};
