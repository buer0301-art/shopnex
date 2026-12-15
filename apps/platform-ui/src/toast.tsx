import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { CheckCircle2Icon, AlertCircleIcon, InfoIcon, XIcon } from 'lucide-react'

type ToastKind = 'success' | 'error' | 'info'
type ToastItem = { id: number; kind: ToastKind; message: string }

type ToastApi = {
  success: (message: string) => void
  error: (message: string) => void
  info: (message: string) => void
}

const ToastContext = createContext<ToastApi | null>(null)
let nextId = 1

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id))
  }, [])

  const push = useCallback((kind: ToastKind, message: string) => {
    const id = nextId++
    setItems((current) => [...current.slice(-3), { id, kind, message }])
    window.setTimeout(() => dismiss(id), kind === 'error' ? 5000 : 3200)
  }, [dismiss])

  const api: ToastApi = {
    success: useCallback((message: string) => push('success', message), [push]),
    error: useCallback((message: string) => push('error', message), [push]),
    info: useCallback((message: string) => push('info', message), [push]),
  }

  return (
    <ToastContext.Provider value={api}>
      {children}
      {items.length > 0 && (
        <div className="toast-viewport" role="region" aria-live="polite">
          {items.map((item) => (
            <div key={item.id} className="toast-item" data-kind={item.kind}>
              <span className="toast-icon">
                {item.kind === 'success' ? (
                  <CheckCircle2Icon size={16} />
                ) : item.kind === 'error' ? (
                  <AlertCircleIcon size={16} />
                ) : (
                  <InfoIcon size={16} />
                )}
              </span>
              <span className="toast-message">{item.message}</span>
              <button type="button" className="toast-close" aria-label="Close" onClick={() => dismiss(item.id)}>
                <XIcon size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  )
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext)
  if (!ctx) {
    return {
      success: () => {},
      error: () => {},
      info: () => {},
    }
  }
  return ctx
}
