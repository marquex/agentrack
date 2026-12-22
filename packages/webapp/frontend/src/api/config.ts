import { apiClient } from "./client";
import type { ConfigFile } from "@/types";

export const configApi = {
  get(): Promise<ConfigFile> {
    return apiClient<ConfigFile>("/config");
  },
};
