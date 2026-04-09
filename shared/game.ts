export const CARD_TYPES = [
  "Assassin",
  "Captain",
  "Duke",
  "Ambassador",
  "Contessa"
] as const;

export type CardType = (typeof CARD_TYPES)[number];

export type PublicCardState = {
  id: string;
  revealed: boolean;
  type: CardType | null;
};

export type PrivateCardState = PublicCardState & {
  type: CardType;
};

export type ClaimRole = Exclude<CardType, "Contessa"> | "Contessa";

export type ActionType =
  | "income"
  | "foreign-aid"
  | "coup"
  | "tax"
  | "assassinate"
  | "steal"
  | "swap";

export type BlockRole = "Duke" | "Captain" | "Ambassador" | "Contessa";

export type BlockType =
  | { role: "Duke"; action: "foreign-aid" }
  | { role: "Captain" | "Ambassador"; action: "steal" }
  | { role: "Contessa"; action: "assassinate" };

export type PendingAction = {
  id: string;
  actorId: string;
  targetId?: string;
  type: ActionType;
  claimedRole?: ClaimRole;
  cost?: number;
  canChallenge: boolean;
  canBlock: boolean;
  status:
    | "awaiting-responses"
    | "awaiting-block-challenge"
    | "resolved"
    | "cancelled";
  block?: {
    blockerId: string;
    role: BlockRole;
  };
};

export type PromptState =
  | {
      type: "action";
      playerId: string;
    }
  | {
      type: "respond";
      action: PendingAction;
      eligiblePlayerIds: string[];
    }
  | {
      type: "reveal";
      playerId: string;
      reason: string;
      count: number;
    }
  | {
      type: "exchange";
      playerId: string;
      options: CardType[];
      keepCount: number;
    }
  | {
      type: "game-over";
      winnerId: string;
    };

export type PlayerPublicState = {
  id: string;
  name: string;
  coins: number;
  cards: PublicCardState[];
  isAlive: boolean;
  isHost: boolean;
};

export type PlayerPrivateState = PlayerPublicState & {
  hand: PrivateCardState[];
};

export type LogEntry = {
  id: string;
  message: string;
};

export type RoomView = {
  roomId: string;
  inviteCode: string;
  phase: "lobby" | "game" | "finished";
  players: PlayerPublicState[];
  selfId: string | null;
  selfHand: PrivateCardState[];
  currentTurnPlayerId: string | null;
  prompt: PromptState | null;
  pendingAction: PendingAction | null;
  started: boolean;
  deckCount: number;
  log: LogEntry[];
  winnerId: string | null;
};

export const CARD_COLORS: Record<CardType, string> = {
  Assassin: "#f97316",
  Captain: "#38bdf8",
  Duke: "#facc15",
  Ambassador: "#4ade80",
  Contessa: "#f472b6"
};

export const ACTION_LABELS: Record<ActionType, string> = {
  income: "Income",
  "foreign-aid": "Foreign Aid",
  coup: "Coup",
  tax: "Tax",
  assassinate: "Assassinate",
  steal: "Steal",
  swap: "Swap Influence"
};
