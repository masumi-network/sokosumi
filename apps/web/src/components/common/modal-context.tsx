"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useRef,
  useState,
} from "react";

import type {
  BetterAuthClientError,
  BetterAuthClientResult,
} from "@/lib/actions/errors/better-auth";
export interface ModalContextType<TItem, TAction> {
  open: boolean;
  setOpen: (open: boolean) => void;
  loading: boolean;
  setLoading: (loading: boolean) => void;
  selectedItem: TItem | null;
  selectedAction: TAction | null;
  openActionModal: (item: TItem, action: TAction) => void;
  closeActionModal: () => void;
  startAction: () => Promise<void>;
}

interface ModalContextProviderProps<TItem, TAction> {
  children: ReactNode;
  onAction: (
    item: TItem,
    action: TAction,
  ) => Promise<BetterAuthClientResult<unknown>>;
  onSuccess?: (action: TAction) => void;
  onError?: (
    action: TAction,
    error: BetterAuthClientError,
    item: TItem,
  ) => void;
  /**
   * Close the modal when the action starts, not when it ends. For an action
   * whose result is on screen at once, so the modal has nothing to wait for.
   */
  closeOnStart?: boolean;
}

export function createModalContext<TItem, TAction>() {
  const Context = createContext<ModalContextType<TItem, TAction> | undefined>(
    undefined,
  );

  function Provider({
    children,
    onAction,
    onSuccess,
    onError,
    closeOnStart = false,
  }: ModalContextProviderProps<TItem, TAction>) {
    const [open, setOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [selectedItem, setSelectedItem] = useState<TItem | null>(null);
    const [selectedAction, setSelectedAction] = useState<TAction | null>(null);
    const inFlightRef = useRef(false);
    const closedOnStartRef = useRef(false);

    const openActionModal = (item: TItem, action: TAction) => {
      if (open) return;
      closedOnStartRef.current = false;
      setSelectedItem(item);
      setSelectedAction(action);
      setOpen(true);
    };

    const closeActionModal = () => {
      if (loading || inFlightRef.current) return;
      setSelectedItem(null);
      setSelectedAction(null);
      setOpen(false);
    };

    const toUnexpectedError = (error: unknown): BetterAuthClientError => ({
      status: 500,
      statusText: error instanceof Error ? error.message : "Unknown Error",
    });

    const startAction = async () => {
      // `open`: a second press during the closing animation starts nothing.
      if (!open || !selectedItem || !selectedAction) return;
      const item = selectedItem;
      const action = selectedAction;
      if (closeOnStart) {
        if (closedOnStartRef.current) return;
        closedOnStartRef.current = true;
        // Not `loading`: the modal is free for the next item during this one.
        setOpen(false);
        try {
          const result = await onAction(item, action);
          if (result.error) onError?.(action, result.error, item);
          else onSuccess?.(action);
        } catch (error) {
          onError?.(action, toUnexpectedError(error), item);
        }
        return;
      }
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setLoading(true);
      try {
        const result = await onAction(item, action);
        if (result.error) {
          onError?.(action, result.error, item);
        } else {
          onSuccess?.(action);
          setOpen(false);
        }
      } catch (error) {
        onError?.(action, toUnexpectedError(error), item);
      } finally {
        inFlightRef.current = false;
        setLoading(false);
      }
    };

    const value: ModalContextType<TItem, TAction> = {
      open,
      setOpen,
      loading,
      setLoading,
      selectedItem,
      selectedAction,
      openActionModal,
      closeActionModal,
      startAction,
    };

    return <Context.Provider value={value}>{children}</Context.Provider>;
  }

  function useModalContext() {
    const context = useContext(Context);
    if (!context) {
      throw new Error(
        "useModalContext must be used within a ModalContextProvider",
      );
    }
    return context;
  }

  return { Provider, useModalContext };
}
