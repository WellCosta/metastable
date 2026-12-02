import { Database, ListOrdered, type LucideIcon, Server, ShieldCheck, Split, Users, Zap } from 'lucide-react';
import type { NodeKind } from '../engine/types';

export const KIND_ICON: Record<NodeKind, LucideIcon> = {
  client: Users,
  gateway: ShieldCheck,
  lb: Split,
  service: Server,
  cache: Zap,
  database: Database,
  queue: ListOrdered,
};

export function KindIcon({ kind, size = 14 }: { kind: NodeKind; size?: number }) {
  const I = KIND_ICON[kind];
  return <I size={size} strokeWidth={2} aria-hidden="true" />;
}
