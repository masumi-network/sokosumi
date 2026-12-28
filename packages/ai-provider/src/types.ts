export interface SokosumiProviderCallOptions {
  coworkerBaseUrl?: string | null;
  coworkerSlug?: string | null;
  sokosumiUserId?: string | null;
  sokosumiOrganizationId?: string | null;
  previousResponseId?: string | null;
  providerConversationId?: string | null;
  getAuthorization?: () => string | Promise<string>;
  onResponseStarted?: (responseId: string) => void | Promise<void>;
  onResponseCompleted?: (responseId: string) => void | Promise<void>;
  onInvalidPreviousResponseId?: () => void | Promise<void>;
  onInvalidProviderConversationId?: () => void | Promise<void>;
}
