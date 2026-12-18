import { create } from 'zustand'

export interface FileToast {
  id: string
  message: string
  tone?: 'default' | 'error'
  /** Reverses the action; the toast offers an Undo button while it is visible. */
  undo?: () => Promise<unknown>
  /** A follow-up, e.g. showing what was just created; the toast closes when it runs. */
  action?: { label: string; run: () => void }
  /**
   * Work still under way (e.g. preparing a download): shown with a spinner and kept until it is
   * updated or dismissed, instead of closing on its own.
   */
  pending?: boolean
}

interface FileToastState {
  toasts: FileToast[]
  show: (toast: Omit<FileToast, 'id'>) => string
  dismiss: (id: string) => void
  /** Changes a toast still shown (e.g. a pending one that finished); a no-op once it is gone. */
  update: (id: string, toast: Partial<Omit<FileToast, 'id'>>) => void
}

const MAX_TOASTS = 3

export const useFileToasts = create<FileToastState>()((set) => ({
  toasts: [],
  show: (toast) => {
    const id = crypto.randomUUID()
    set((state) => ({ toasts: [...state.toasts, { ...toast, id }].slice(-MAX_TOASTS) }))
    return id
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
  update: (id, patch) => set((state) => ({ toasts: state.toasts.map((toast) => toast.id === id ? { ...toast, ...patch, id } : toast) })),
}))
