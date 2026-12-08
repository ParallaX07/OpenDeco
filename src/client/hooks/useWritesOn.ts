import { useStatus } from "./useStatus";

// Whether writes for one area are on (the server refuses them otherwise).
export function useWritesOn(area: string): boolean {
  const { data } = useStatus();
  return data?.writes.includes(area) ?? false;
}
