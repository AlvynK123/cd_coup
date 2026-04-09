import express from "express";
import { createServer } from "node:http";
import path from "node:path";
import { Server } from "socket.io";
import { customAlphabet } from "nanoid";
import {
  ACTION_LABELS,
  CARD_TYPES,
  type ActionType,
  type BlockRole,
  type CardType,
  type LogEntry,
  type PendingAction,
  type PlayerPrivateState,
  type PlayerPublicState,
  type PromptState,
  type RoomView
} from "../shared/game.js";

const PORT = Number(process.env.PORT ?? 3001);
const makeId = customAlphabet("23456789ABCDEFGHJKLMNPQRSTUVWXYZ", 6);

type RoomPhase = "lobby" | "game" | "finished";

type RoomPlayer = PlayerPrivateState & {
  socketId: string;
};

type ChallengeContext =
  | {
      kind: "action";
      action: PendingAction;
      challengerId: string;
    }
  | {
      kind: "block";
      action: PendingAction;
      challengerId: string;
      blockerId: string;
      role: BlockRole;
    }
  | {
      kind: "failed-block";
      action: PendingAction;
    };

type RoomState = {
  roomId: string;
  inviteCode: string;
  hostId: string;
  phase: RoomPhase;
  started: boolean;
  players: RoomPlayer[];
  deck: CardType[];
  turnIndex: number;
  prompt: PromptState | null;
  pendingAction: PendingAction | null;
  winnerId: string | null;
  logs: LogEntry[];
  challengeContext?: ChallengeContext;
};

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: true,
    credentials: true
  }
});

const distPath = path.resolve(process.cwd(), "dist");
app.use(express.static(distPath));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

const rooms = new Map<string, RoomState>();

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swapIndex]] = [copy[swapIndex], copy[index]];
  }
  return copy;
}

function makeDeck(): CardType[] {
  return shuffle(CARD_TYPES.flatMap((card) => [card, card, card]));
}

function makeCard(type: CardType) {
  return {
    id: `${type}-${Math.random().toString(36).slice(2, 10)}`,
    revealed: false,
    type
  };
}

function addLog(room: RoomState, message: string) {
  room.logs.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    message
  });
  room.logs = room.logs.slice(0, 18);
}

function publicPlayer(player: RoomPlayer): PlayerPublicState {
  return {
    id: player.id,
    name: player.name,
    coins: player.coins,
    isAlive: player.isAlive,
    isHost: player.isHost,
    cards: player.hand.map((card) => ({
      id: card.id,
      revealed: card.revealed,
      type: card.revealed ? card.type : null
    }))
  };
}

function getAlivePlayers(room: RoomState) {
  return room.players.filter((player) => player.isAlive);
}

function getCurrentPlayer(room: RoomState) {
  const alive = getAlivePlayers(room);
  if (alive.length === 0) {
    return undefined;
  }
  const currentId = alive[room.turnIndex % alive.length]?.id;
  return room.players.find((player) => player.id === currentId);
}

function nextTurn(room: RoomState) {
  const alive = getAlivePlayers(room);
  if (alive.length <= 1) {
    const winner = alive[0];
    room.phase = "finished";
    room.started = true;
    room.winnerId = winner?.id ?? null;
    room.prompt = winner
      ? {
          type: "game-over",
          winnerId: winner.id
        }
      : null;
    if (winner) {
      addLog(room, `${winner.name} wins the table.`);
    }
    return;
  }

  const current = getCurrentPlayer(room);
  const currentAliveIndex = alive.findIndex((player) => player.id === current?.id);
  room.turnIndex = currentAliveIndex >= 0 ? (currentAliveIndex + 1) % alive.length : 0;
  room.pendingAction = null;
  room.challengeContext = undefined;
  room.prompt = {
    type: "action",
    playerId: alive[room.turnIndex].id
  };
}

function promptReveal(room: RoomState, playerId: string, reason: string, count = 1) {
  room.prompt = {
    type: "reveal",
    playerId,
    reason,
    count
  };
}

function drawCard(room: RoomState): CardType {
  const next = room.deck.pop();
  if (!next) {
    throw new Error("Deck is empty");
  }
  return next;
}

function replaceClaimedCard(room: RoomState, player: RoomPlayer, role: CardType) {
  const card = player.hand.find((entry) => !entry.revealed && entry.type === role);
  if (!card) {
    return false;
  }
  card.revealed = false;
  room.deck.unshift(card.type);
  room.deck = shuffle(room.deck);
  card.type = drawCard(room);
  return true;
}

function startRoom(room: RoomState) {
  room.phase = "game";
  room.started = true;
  room.winnerId = null;
  room.deck = makeDeck();
  room.pendingAction = null;
  room.challengeContext = undefined;
  room.logs = [];

  for (const player of room.players) {
    player.coins = 2;
    player.isAlive = true;
    player.hand = [makeCard(drawCard(room)), makeCard(drawCard(room))];
  }

  room.turnIndex = 0;
  room.prompt = {
    type: "action",
    playerId: room.players[0].id
  };
  addLog(room, `Game started with ${room.players.length} players.`);
}

function findRoomByCode(inviteCode: string) {
  for (const room of rooms.values()) {
    if (room.inviteCode === inviteCode) {
      return room;
    }
  }
  return undefined;
}

function getView(room: RoomState, selfId: string | null): RoomView {
  const self = room.players.find((player) => player.id === selfId) ?? null;
  return {
    roomId: room.roomId,
    inviteCode: room.inviteCode,
    phase: room.phase,
    players: room.players.map(publicPlayer),
    selfId,
    selfHand: self?.hand ?? [],
    currentTurnPlayerId:
      room.prompt?.type === "action" ? room.prompt.playerId : getCurrentPlayer(room)?.id ?? null,
    prompt: room.prompt,
    pendingAction: room.pendingAction,
    started: room.started,
    deckCount: room.deck.length,
    log: room.logs,
    winnerId: room.winnerId
  };
}

function broadcastRoom(room: RoomState) {
  for (const player of room.players) {
    io.to(player.socketId).emit("room:update", getView(room, player.id));
  }
}

function ensureTurnPlayer(room: RoomState, playerId: string) {
  return room.prompt?.type === "action" && room.prompt.playerId === playerId;
}

function livingTargets(room: RoomState, actorId: string) {
  return room.players.filter((player) => player.isAlive && player.id !== actorId);
}

function createPendingAction(
  actorId: string,
  type: ActionType,
  targetId?: string
): PendingAction {
  const claimedRole =
    type === "tax"
      ? "Duke"
      : type === "assassinate"
        ? "Assassin"
        : type === "steal"
          ? "Captain"
          : type === "swap"
            ? "Ambassador"
            : undefined;
  const cost = type === "assassinate" ? 3 : type === "coup" ? 7 : 0;
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    actorId,
    targetId,
    type,
    claimedRole,
    cost,
    canChallenge: ["tax", "assassinate", "steal", "swap"].includes(type),
    canBlock: ["foreign-aid", "assassinate", "steal"].includes(type),
    status: "awaiting-responses"
  };
}

function completeTurn(room: RoomState) {
  room.pendingAction = null;
  room.challengeContext = undefined;
  if (room.prompt?.type !== "reveal" && room.prompt?.type !== "exchange") {
    nextTurn(room);
  }
}

function resolveAction(room: RoomState, action: PendingAction) {
  const actor = room.players.find((player) => player.id === action.actorId);
  const target = action.targetId
    ? room.players.find((player) => player.id === action.targetId)
    : undefined;

  if (!actor || !actor.isAlive) {
    completeTurn(room);
    return;
  }

  switch (action.type) {
    case "income":
      actor.coins += 1;
      addLog(room, `${actor.name} takes Income.`);
      completeTurn(room);
      return;
    case "foreign-aid":
      actor.coins += 2;
      addLog(room, `${actor.name} takes Foreign Aid.`);
      completeTurn(room);
      return;
    case "coup":
      if (!target || !target.isAlive) {
        completeTurn(room);
        return;
      }
      addLog(room, `${actor.name} launches a Coup on ${target.name}.`);
      promptReveal(room, target.id, "Choose an influence to lose from the Coup.");
      return;
    case "tax":
      actor.coins += 3;
      addLog(room, `${actor.name} takes Tax as Duke.`);
      completeTurn(room);
      return;
    case "assassinate":
      if (!target || !target.isAlive) {
        completeTurn(room);
        return;
      }
      addLog(room, `${actor.name} assassinates ${target.name}.`);
      promptReveal(room, target.id, "Choose an influence to lose from the assassination.");
      return;
    case "steal":
      if (!target || !target.isAlive) {
        completeTurn(room);
        return;
      }
      const stolen = Math.min(2, target.coins);
      target.coins -= stolen;
      actor.coins += stolen;
      addLog(room, `${actor.name} steals ${stolen} coin${stolen === 1 ? "" : "s"} from ${target.name}.`);
      completeTurn(room);
      return;
    case "swap":
      const options = [drawCard(room), drawCard(room), ...actor.hand.filter((card) => !card.revealed).map((card) => card.type)];
      room.prompt = {
        type: "exchange",
        playerId: actor.id,
        options,
        keepCount: actor.hand.filter((card) => !card.revealed).length
      };
      addLog(room, `${actor.name} is swapping influence.`);
      return;
  }
}

function afterReveal(room: RoomState) {
  if (room.challengeContext) {
    const context = room.challengeContext;
    const actor = room.players.find((player) => player.id === context.action.actorId);
    if (context.kind === "action") {
      const role = context.action.claimedRole as CardType;
      if (actor && replaceClaimedCard(room, actor, role)) {
        addLog(room, `${actor.name} proves ${role} and redraws.`);
        room.challengeContext = undefined;
        room.prompt = {
          type: "respond",
          action: context.action,
          eligiblePlayerIds: room.players
            .filter((player) => player.isAlive && player.id !== context.action.actorId)
            .map((player) => player.id)
        };
        return;
      }
      room.challengeContext = undefined;
      completeTurn(room);
      return;
    }

    if (context.kind === "failed-block") {
      room.challengeContext = undefined;
      room.prompt = {
        type: "respond",
        action: context.action,
        eligiblePlayerIds: room.players
          .filter((player) => player.isAlive && player.id !== context.action.actorId)
          .map((player) => player.id)
      };
      return;
    }

    const blocker = room.players.find((player) => player.id === context.blockerId);
    if (blocker && replaceClaimedCard(room, blocker, context.role)) {
      addLog(room, `${blocker.name} proves ${context.role} and keeps the block.`);
      room.pendingAction = null;
      room.challengeContext = undefined;
      nextTurn(room);
      return;
    }

    room.challengeContext = undefined;
    if (room.pendingAction) {
      room.prompt = {
        type: "respond",
        action: room.pendingAction,
        eligiblePlayerIds: room.players
          .filter((player) => player.isAlive && player.id !== room.pendingAction?.actorId)
          .map((player) => player.id)
      };
      return;
    }
  }

  if (!room.pendingAction) {
    nextTurn(room);
    return;
  }

  const pending = room.pendingAction;
  if (pending.type === "coup" || pending.type === "assassinate") {
    completeTurn(room);
  } else {
    nextTurn(room);
  }
}

io.on("connection", (socket) => {
  socket.on("room:create", ({ name }: { name: string }) => {
    const roomId = `room-${makeId()}`;
    const inviteCode = makeId();
    const playerId = `player-${makeId()}`;
    const player: RoomPlayer = {
      id: playerId,
      name: name.trim().slice(0, 20) || "Host",
      coins: 2,
      hand: [],
      isAlive: true,
      isHost: true,
      socketId: socket.id,
      cards: []
    };

    const room: RoomState = {
      roomId,
      inviteCode,
      hostId: playerId,
      phase: "lobby",
      started: false,
      players: [player],
      deck: [],
      turnIndex: 0,
      prompt: null,
      pendingAction: null,
      winnerId: null,
      logs: []
    };

    rooms.set(roomId, room);
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.playerId = playerId;
    socket.emit("room:joined", getView(room, playerId));
    broadcastRoom(room);
  });

  socket.on("room:join", ({ code, name }: { code: string; name: string }) => {
    const room = findRoomByCode(code.trim().toUpperCase());
    if (!room) {
      socket.emit("room:error", "Invite link is invalid.");
      return;
    }
    if (room.players.length >= 4) {
      socket.emit("room:error", "This table is full. Max 4 players for now.");
      return;
    }
    if (room.started) {
      socket.emit("room:error", "This game has already started.");
      return;
    }

    const playerId = `player-${makeId()}`;
    room.players.push({
      id: playerId,
      name: name.trim().slice(0, 20) || `Player ${room.players.length + 1}`,
      coins: 2,
      hand: [],
      isAlive: true,
      socketId: socket.id,
      cards: [],
      isHost: false
    });
    socket.join(room.roomId);
    socket.data.roomId = room.roomId;
    socket.data.playerId = playerId;
    addLog(room, `${name.trim() || "A player"} joined the lobby.`);
    socket.emit("room:joined", getView(room, playerId));
    broadcastRoom(room);
  });

  socket.on("room:start", () => {
    const room = rooms.get(socket.data.roomId);
    const playerId = socket.data.playerId;
    if (!room || !playerId || room.hostId !== playerId) {
      return;
    }
    if (room.players.length < 2) {
      socket.emit("room:error", "You need at least 2 players to start.");
      return;
    }
    startRoom(room);
    broadcastRoom(room);
  });

  socket.on(
    "game:act",
    ({ type, targetId }: { type: ActionType; targetId?: string }) => {
      const room = rooms.get(socket.data.roomId);
      const playerId = socket.data.playerId;
      if (!room || !playerId || !ensureTurnPlayer(room, playerId)) {
        return;
      }

      const actor = room.players.find((player) => player.id === playerId);
      if (!actor) {
        return;
      }

      const mandatoryCoup = actor.coins >= 10;
      if (mandatoryCoup && type !== "coup") {
        socket.emit("room:error", "You have 10+ coins. You must Coup.");
        return;
      }

      if (type === "coup" && actor.coins < 7) {
        socket.emit("room:error", "You need 7 coins to Coup.");
        return;
      }
      if (type === "assassinate" && actor.coins < 3) {
        socket.emit("room:error", "You need 3 coins to assassinate.");
        return;
      }

      if (["coup", "assassinate", "steal"].includes(type) && !targetId) {
        socket.emit("room:error", "This action needs a target.");
        return;
      }
      if (targetId && !livingTargets(room, playerId).some((player) => player.id === targetId)) {
        socket.emit("room:error", "Target is not valid.");
        return;
      }

      const action = createPendingAction(playerId, type, targetId);
      actor.coins -= action.cost ?? 0;
      room.pendingAction = action;

      const eligible = room.players
        .filter((player) => player.isAlive && player.id !== playerId)
        .map((player) => player.id);

      addLog(
        room,
        targetId
          ? `${actor.name} declares ${ACTION_LABELS[type]} on ${room.players.find((player) => player.id === targetId)?.name}.`
          : `${actor.name} declares ${ACTION_LABELS[type]}.`
      );

      if (!action.canChallenge && !action.canBlock) {
        resolveAction(room, action);
      } else {
        room.prompt = {
          type: "respond",
          action,
          eligiblePlayerIds: eligible
        };
      }

      broadcastRoom(room);
    }
  );

  socket.on(
    "game:respond",
    ({
      response,
      role
    }: {
      response: "allow" | "challenge" | "block";
      role?: BlockRole;
    }) => {
      const room = rooms.get(socket.data.roomId);
      const playerId = socket.data.playerId;
      if (!room || !playerId || room.prompt?.type !== "respond" || !room.pendingAction) {
        return;
      }
      if (!room.prompt.eligiblePlayerIds.includes(playerId)) {
        return;
      }

      const player = room.players.find((entry) => entry.id === playerId);
      if (!player) {
        return;
      }

      if (response === "allow") {
        room.prompt.eligiblePlayerIds = room.prompt.eligiblePlayerIds.filter((id) => id !== playerId);
        if (room.prompt.eligiblePlayerIds.length === 0) {
          resolveAction(room, room.pendingAction);
        }
        broadcastRoom(room);
        return;
      }

      if (response === "challenge" && room.pendingAction.canChallenge) {
        const actor = room.players.find((entry) => entry.id === room.pendingAction?.actorId);
        if (!actor || !room.pendingAction.claimedRole) {
          return;
        }
        const hasRole = actor.hand.some(
          (card) => !card.revealed && card.type === room.pendingAction?.claimedRole
        );
        if (hasRole) {
          addLog(room, `${player.name} challenges ${actor.name} and loses.`);
          room.challengeContext = {
            kind: "action",
            action: room.pendingAction,
            challengerId: playerId
          };
          promptReveal(room, playerId, `You lost the challenge against ${actor.name}.`);
        } else {
          const claimedRole = room.pendingAction.claimedRole ?? "the action";
          addLog(room, `${player.name} successfully challenges ${actor.name}.`);
          const refund = room.pendingAction.cost ?? 0;
          actor.coins += refund;
          room.pendingAction = null;
          room.challengeContext = undefined;
          promptReveal(room, actor.id, `You were bluffing ${claimedRole}.`);
        }
        broadcastRoom(room);
        return;
      }

      if (response === "block" && role && room.pendingAction.canBlock) {
        const pending = room.pendingAction;
        const validRole =
          (pending.type === "foreign-aid" && role === "Duke") ||
          (pending.type === "steal" && (role === "Captain" || role === "Ambassador")) ||
          (pending.type === "assassinate" && role === "Contessa");
        if (!validRole) {
          socket.emit("room:error", "That block is not valid for this action.");
          return;
        }

        pending.block = {
          blockerId: playerId,
          role
        };
        pending.status = "awaiting-block-challenge";
        room.prompt = {
          type: "respond",
          action: pending,
          eligiblePlayerIds: [pending.actorId]
        };
        addLog(room, `${player.name} blocks with ${role}.`);
        broadcastRoom(room);
      }
    }
  );

  socket.on("game:block-challenge", () => {
    const room = rooms.get(socket.data.roomId);
    const playerId = socket.data.playerId;
    if (
      !room ||
      !playerId ||
      room.prompt?.type !== "respond" ||
      !room.pendingAction?.block ||
      room.pendingAction.actorId !== playerId
    ) {
      return;
    }

    const actor = room.players.find((entry) => entry.id === playerId);
    const blocker = room.players.find((entry) => entry.id === room.pendingAction?.block?.blockerId);
    const role = room.pendingAction.block.role;
    if (!actor || !blocker) {
      return;
    }

    const hasRole = blocker.hand.some((card) => !card.revealed && card.type === role);
    if (hasRole) {
      addLog(room, `${actor.name} challenges ${blocker.name}'s block and loses.`);
      room.challengeContext = {
        kind: "block",
        action: room.pendingAction,
        challengerId: actor.id,
        blockerId: blocker.id,
        role
      };
      promptReveal(room, actor.id, `You lost the challenge against ${blocker.name}'s block.`);
        } else {
          addLog(room, `${actor.name} breaks ${blocker.name}'s bluffing block.`);
          const action = room.pendingAction;
          room.challengeContext = {
            kind: "failed-block",
            action
          };
          delete action.block;
          promptReveal(room, blocker.id, `You failed to prove ${role} for the block.`);
        }

    broadcastRoom(room);
  });

  socket.on("game:accept-block", () => {
    const room = rooms.get(socket.data.roomId);
    const playerId = socket.data.playerId;
    if (
      !room ||
      !playerId ||
      room.prompt?.type !== "respond" ||
      !room.pendingAction?.block ||
      room.pendingAction.actorId !== playerId
    ) {
      return;
    }
    const actor = room.players.find((entry) => entry.id === playerId);
    const blocker = room.players.find((entry) => entry.id === room.pendingAction?.block?.blockerId);
    addLog(
      room,
      `${actor?.name ?? "Player"} accepts ${blocker?.name ?? "the player"}'s block.`
    );
    room.pendingAction = null;
    nextTurn(room);
    broadcastRoom(room);
  });

  socket.on("game:reveal", ({ cardId }: { cardId: string }) => {
    const room = rooms.get(socket.data.roomId);
    const playerId = socket.data.playerId;
    if (!room || !playerId || room.prompt?.type !== "reveal" || room.prompt.playerId !== playerId) {
      return;
    }

    const player = room.players.find((entry) => entry.id === playerId);
    const card = player?.hand.find((entry) => entry.id === cardId && !entry.revealed);
    if (!player || !card) {
      return;
    }

    card.revealed = true;
    if (!player.hand.some((entry) => !entry.revealed)) {
      player.isAlive = false;
      addLog(room, `${player.name} is eliminated.`);
    } else {
      addLog(room, `${player.name} reveals ${card.type}.`);
    }

    afterReveal(room);
    broadcastRoom(room);
  });

  socket.on("game:exchange", ({ selected }: { selected: CardType[] }) => {
    const room = rooms.get(socket.data.roomId);
    const playerId = socket.data.playerId;
    if (!room || !playerId || room.prompt?.type !== "exchange" || room.prompt.playerId !== playerId) {
      return;
    }

    const player = room.players.find((entry) => entry.id === playerId);
    if (!player) {
      return;
    }

    if (selected.length !== room.prompt.keepCount) {
      socket.emit("room:error", "You need to keep the correct number of cards.");
      return;
    }

    const pool = [...room.prompt.options];
    for (const cardType of selected) {
      const poolIndex = pool.findIndex((entry) => entry === cardType);
      if (poolIndex === -1) {
        socket.emit("room:error", "Invalid exchange selection.");
        return;
      }
      pool.splice(poolIndex, 1);
    }

    const hiddenCards = player.hand.filter((entry) => !entry.revealed);
    hiddenCards.forEach((card, index) => {
      card.type = selected[index];
    });
    room.deck.push(...pool);
    room.deck = shuffle(room.deck);
    addLog(room, `${player.name} finishes the influence swap.`);
    nextTurn(room);
    broadcastRoom(room);
  });

  socket.on("disconnect", () => {
    const roomId = socket.data.roomId as string | undefined;
    const playerId = socket.data.playerId as string | undefined;
    if (!roomId || !playerId) {
      return;
    }

    const room = rooms.get(roomId);
    if (!room) {
      return;
    }

    room.players = room.players.filter((player) => player.id !== playerId);
    addLog(room, `A player disconnected.`);
    if (room.players.length === 0) {
      rooms.delete(roomId);
      return;
    }

    if (room.hostId === playerId) {
      room.hostId = room.players[0].id;
      room.players[0].isHost = true;
    }

    if (room.phase === "lobby") {
      broadcastRoom(room);
      return;
    }

    const remaining = getAlivePlayers(room);
    if (remaining.length <= 1) {
      room.phase = "finished";
      room.winnerId = remaining[0]?.id ?? null;
      room.prompt = remaining[0]
        ? { type: "game-over", winnerId: remaining[0].id }
        : null;
    } else if (room.prompt?.type === "action" && room.prompt.playerId === playerId) {
      room.turnIndex = 0;
      room.prompt = { type: "action", playerId: remaining[0].id };
    }

    broadcastRoom(room);
  });
});

httpServer.listen(PORT, () => {
  console.log(`Coup server running on http://localhost:${PORT}`);
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(distPath, "index.html"));
});
