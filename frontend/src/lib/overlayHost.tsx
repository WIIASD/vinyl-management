import { createContext, type ReactNode, type RefObject, useContext, useEffect } from "react";

const OverlayHostContext = createContext(true);

export interface OverlayHostProviderProps {
  active: boolean;
  children: ReactNode;
}

export function OverlayHostProvider({ active, children }: OverlayHostProviderProps) {
  const parentActive = useContext(OverlayHostContext);
  return (
    <OverlayHostContext.Provider value={parentActive && active}>
      {children}
    </OverlayHostContext.Provider>
  );
}

export function useOverlayHostActive(): boolean {
  return useContext(OverlayHostContext);
}

export function useHostedOpen(open: boolean): boolean {
  const hostActive = useOverlayHostActive();
  return open && hostActive;
}

export function useCloseDialogOnHostExit(dialogRef: RefObject<HTMLDialogElement | null>): void {
  const hostActive = useOverlayHostActive();
  useEffect(() => {
    if (!hostActive && dialogRef.current?.open) {
      dialogRef.current.close();
    }
  }, [hostActive, dialogRef]);
}
