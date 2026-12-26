/**
 * Accessible button component supporting primary, secondary, ghost, danger, and labelled icon-only variants.
 * Guarantees minimum 44x44px touch targets across mobile and desktop viewports.
 */
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'md' | 'sm';

type BaseButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
};

type RegularButtonProps = BaseButtonProps & {
  iconOnly?: false;
  children: ReactNode;
};

type IconOnlyButtonProps = BaseButtonProps & {
  iconOnly: true;
  'aria-label': string;
  children: ReactNode;
};

export type ButtonProps = RegularButtonProps | IconOnlyButtonProps;

export function Button({
  variant = 'primary',
  size = 'md',
  iconOnly = false,
  className,
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  const classes = [
    'ui-btn',
    `ui-btn-${variant}`,
    size === 'sm' ? 'ui-btn-sm' : '',
    iconOnly ? 'ui-btn-icon' : '',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}
