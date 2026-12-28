"use client";

import { createContext, type ReactNode, useContext, useState } from "react";

import { useLatestRef } from "@/hooks/effects/use-latest-ref";

interface SeatManagementContextValue {
  showSeatManagement: boolean;
  unusedSeats: number;
  isMemberSeatAssigned: (
    memberId: string,
    hasSeatFromServer: boolean,
  ) => boolean;
  tryBeginSeatAssign: (memberId: string) => boolean;
  cancelSeatAssign: (memberId: string) => void;
  notifySeatUnassigned: (memberId: string) => void;
}

const SeatManagementContext = createContext<SeatManagementContextValue>({
  showSeatManagement: false,
  unusedSeats: 0,
  isMemberSeatAssigned: (_memberId, hasSeatFromServer) => hasSeatFromServer,
  tryBeginSeatAssign: () => false,
  cancelSeatAssign: () => {},
  notifySeatUnassigned: () => {},
});

interface SeatOptimisticState {
  seatDelta: number;
  optimisticallyAssignedMemberIds: Set<string>;
  optimisticallyUnassignedMemberIds: Set<string>;
  reassignedFromUnassignedMemberIds: Set<string>;
}

function createInitialOptimisticState(): SeatOptimisticState {
  return {
    seatDelta: 0,
    optimisticallyAssignedMemberIds: new Set(),
    optimisticallyUnassignedMemberIds: new Set(),
    reassignedFromUnassignedMemberIds: new Set(),
  };
}

function computeUnusedSeats(
  serverUnusedSeats: number,
  state: SeatOptimisticState,
): number {
  return Math.max(0, serverUnusedSeats + state.seatDelta);
}

export function SeatManagementContextProvider({
  children,
  showSeatManagement,
  unusedSeats: serverUnusedSeats,
  serverAssignedMemberIds,
}: {
  children: ReactNode;
  showSeatManagement: boolean;
  unusedSeats: number;
  serverAssignedMemberIds?: readonly string[];
}) {
  const [optimisticState, setOptimisticState] = useState<SeatOptimisticState>(
    createInitialOptimisticState,
  );
  // Seat handlers read and write these refs, not a setState updater: React
  // may defer an updater to the next render, so a value it sets is not
  // there when the handler returns. `useLatestRef` re-syncs them in a layout
  // effect from committed values only, so a discarded render cannot leave them
  // stale.
  const latestOptimisticStateRef = useLatestRef(optimisticState);
  const latestServerUnusedSeatsRef = useLatestRef(serverUnusedSeats);
  const serverStateKey = `${serverUnusedSeats}:${
    serverAssignedMemberIds ? [...serverAssignedMemberIds].sort().join(",") : ""
  }`;
  const [syncedServerStateKey, setSyncedServerStateKey] =
    useState(serverStateKey);

  if (serverStateKey !== syncedServerStateKey) {
    setSyncedServerStateKey(serverStateKey);
    setOptimisticState(createInitialOptimisticState());
  }

  function updateOptimisticState(
    next: (prev: SeatOptimisticState) => SeatOptimisticState,
  ): void {
    const nextState = next(latestOptimisticStateRef.current);
    latestOptimisticStateRef.current = nextState;
    setOptimisticState(nextState);
  }

  const unusedSeats = computeUnusedSeats(serverUnusedSeats, optimisticState);

  function isMemberSeatAssigned(
    memberId: string,
    hasSeatFromServer: boolean,
  ): boolean {
    if (optimisticState.optimisticallyAssignedMemberIds.has(memberId)) {
      return true;
    }
    if (optimisticState.optimisticallyUnassignedMemberIds.has(memberId)) {
      return false;
    }
    return hasSeatFromServer;
  }

  function tryBeginSeatAssign(memberId: string): boolean {
    const prev = latestOptimisticStateRef.current;
    if (
      computeUnusedSeats(latestServerUnusedSeatsRef.current, prev) <= 0 ||
      prev.optimisticallyAssignedMemberIds.has(memberId)
    ) {
      return false;
    }

    updateOptimisticState((current) => {
      const wasUnassigned =
        current.optimisticallyUnassignedMemberIds.has(memberId);
      const nextAssigned = new Set(current.optimisticallyAssignedMemberIds);
      nextAssigned.add(memberId);
      const nextUnassigned = new Set(current.optimisticallyUnassignedMemberIds);
      nextUnassigned.delete(memberId);
      const nextReassigned = new Set(current.reassignedFromUnassignedMemberIds);
      if (wasUnassigned) {
        nextReassigned.add(memberId);
      }

      return {
        seatDelta: current.seatDelta - 1,
        optimisticallyAssignedMemberIds: nextAssigned,
        optimisticallyUnassignedMemberIds: nextUnassigned,
        reassignedFromUnassignedMemberIds: nextReassigned,
      };
    });
    return true;
  }

  function cancelSeatAssign(memberId: string): void {
    updateOptimisticState((prev) => {
      if (!prev.optimisticallyAssignedMemberIds.has(memberId)) {
        return prev;
      }

      const nextAssigned = new Set(prev.optimisticallyAssignedMemberIds);
      nextAssigned.delete(memberId);
      const nextUnassigned = new Set(prev.optimisticallyUnassignedMemberIds);
      const nextReassigned = new Set(prev.reassignedFromUnassignedMemberIds);
      if (nextReassigned.delete(memberId)) {
        nextUnassigned.add(memberId);
      }
      return {
        seatDelta: prev.seatDelta + 1,
        optimisticallyAssignedMemberIds: nextAssigned,
        optimisticallyUnassignedMemberIds: nextUnassigned,
        reassignedFromUnassignedMemberIds: nextReassigned,
      };
    });
  }

  function notifySeatUnassigned(memberId: string): void {
    updateOptimisticState((prev) => {
      if (prev.optimisticallyUnassignedMemberIds.has(memberId)) {
        return prev;
      }

      const nextAssigned = new Set(prev.optimisticallyAssignedMemberIds);
      nextAssigned.delete(memberId);
      const nextUnassigned = new Set(prev.optimisticallyUnassignedMemberIds);
      nextUnassigned.add(memberId);
      const nextReassigned = new Set(prev.reassignedFromUnassignedMemberIds);
      nextReassigned.delete(memberId);

      return {
        seatDelta: prev.seatDelta + 1,
        optimisticallyAssignedMemberIds: nextAssigned,
        optimisticallyUnassignedMemberIds: nextUnassigned,
        reassignedFromUnassignedMemberIds: nextReassigned,
      };
    });
  }

  return (
    <SeatManagementContext
      value={{
        showSeatManagement,
        unusedSeats,
        isMemberSeatAssigned,
        tryBeginSeatAssign,
        cancelSeatAssign,
        notifySeatUnassigned,
      }}
    >
      {children}
    </SeatManagementContext>
  );
}

export function useSeatManagementContext(): SeatManagementContextValue {
  return useContext(SeatManagementContext);
}
