import React from 'react';
import './ui.css';

/**
 * Botón (guía §6.1). `primary`: la acción importante del contexto (una por contexto); `neutral`: secundaria;
 * `destructive`: borra o deshace algo (con confirmación si no se puede deshacer); `ghost`: acción liviana dentro de
 * una barra. `pending` muestra progreso, conserva el ancho y bloquea el doble envío. `compact` para densidad
 * compacta (§5). Con sólo ícono, va `aria-label`.
 */
export type ButtonVariant = 'primary' | 'neutral' | 'destructive' | 'ghost';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  compact?: boolean;
  pending?: boolean;
  icon?: React.ReactNode;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'neutral', compact, pending, icon, className, disabled, children, type = 'button', ...rest }, ref) {
  const cls = ['ui-btn', variant !== 'neutral' && variant, compact && 'compact', className].filter(Boolean).join(' ');
  return <button ref={ref} type={type} className={cls} disabled={disabled || pending} aria-busy={pending || undefined} {...rest}>
    {pending ? <span className="ui-spin" aria-hidden="true"/> : icon}
    {children}
  </button>;
});
