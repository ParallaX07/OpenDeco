import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { meSchema } from "@shared/schemas/auth";
import { api } from "@/lib/api";

export function useLogout() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => api("/api/auth/logout", meSchema, { method: "POST" }),
    onSuccess: async () => {
      qc.clear();
      await navigate({ to: "/login" });
    },
  });
}
