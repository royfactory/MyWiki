import { create } from 'zustand';

export type TeamspaceDialog =
  | { kind: 'create' }
  | { kind: 'browse' }
  | { kind: 'settings'; teamspaceId: string; tab: 'general' | 'members' | 'verify' }
  | { kind: 'leave'; teamspaceId: string };

export const useTeamspaceDialogs = create<{
  dialog: TeamspaceDialog | null;
  open: (d: TeamspaceDialog) => void;
  close: () => void;
}>((set) => ({
  dialog: null,
  open: (dialog) => set({ dialog }),
  close: () => set({ dialog: null }),
}));
