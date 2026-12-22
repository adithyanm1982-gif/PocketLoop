import type { HTMLAttributes, ReactNode } from 'react';

export type SimulatedBadgeProps = {
  variant?: 'simulated' | 'assumption';
  label?: string;
  children?: ReactNode;
  className?: string;
  title?: string;
} & Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'className' | 'title'>;

export function SimulatedBadge(_props: SimulatedBadgeProps) {
  return null;
}
