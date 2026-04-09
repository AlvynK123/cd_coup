import { useEffect, useMemo, useState } from "react";
import { io, type Socket } from "socket.io-client";
import {
  ACTION_LABELS,
  CARD_COLORS,
  type ActionType,
  type BlockRole,
  type CardType,
  type PendingAction,
  type PlayerPublicState,
  type PromptState,
  type PrivateCardState,
  type RoomView
} from "../shared/game";

const socket: Socket = io({
  autoConnect: true
});

const BLOCK_OPTIONS: Record<ActionType, BlockRole[]> = {
  income: [],
  "foreign-aid": ["Duke"],
  coup: [],
  tax: [],
  assassinate: ["Contessa"],
  steal: ["Captain", "Ambassador"],
  swap: []
};

const DEFAULT_ROOM: RoomView = {
  roomId: "",
  inviteCode: "",
  phase: "lobby",
  players: [],
  selfId: null,
  selfHand: [],
  currentTurnPlayerId: null,
  prompt: null,
  pendingAction: null,
  started: false,
  deckCount: 0,
  log: [],
  winnerId: null
};

function getCardAssetPath(card: CardType) {
  return `/card-faces/${card.toLowerCase()}.PNG`;
}

function formatActionPrompt(action: PendingAction, players: PlayerPublicState[]) {
  const actor = players.find((player) => player.id === action.actorId)?.name ?? "Player";
  const target = players.find((player) => player.id === action.targetId)?.name;
  const sentence = target
    ? `${actor} declared ${ACTION_LABELS[action.type]} on ${target}.`
    : `${actor} declared ${ACTION_LABELS[action.type]}.`;

  if (!action.block) {
    return sentence;
  }

  const blocker =
    players.find((player) => player.id === action.block?.blockerId)?.name ?? "A player";
  return `${sentence} ${blocker} blocks with ${action.block.role}.`;
}

function getBannerText(prompt: PromptState | null, players: PlayerPublicState[]) {
  if (!prompt) {
    return "Set the table and share the room.";
  }
  if (prompt.type === "action") {
    const player = players.find((entry) => entry.id === prompt.playerId);
    return `${player?.name ?? "A player"} is on turn.`;
  }
  if (prompt.type === "respond") {
    return formatActionPrompt(prompt.action, players);
  }
  if (prompt.type === "reveal") {
    const player = players.find((entry) => entry.id === prompt.playerId);
    return `${player?.name ?? "A player"} must reveal an influence card.`;
  }
  if (prompt.type === "exchange") {
    const player = players.find((entry) => entry.id === prompt.playerId);
    return `${player?.name ?? "A player"} is choosing new influence.`;
  }
  const winner = players.find((entry) => entry.id === prompt.winnerId);
  return `${winner?.name ?? "A player"} wins the table.`;
}

function FaceCard({
  card,
  concealed = false,
  large = false,
  interactive = false,
  selected = false,
  onClick
}: {
  card: PrivateCardState | { id: string; revealed: boolean; type: CardType | null };
  concealed?: boolean;
  large?: boolean;
  interactive?: boolean;
  selected?: boolean;
  onClick?: () => void;
}) {
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    setImageFailed(false);
  }, [card.type]);

  const showImage = !concealed && !!card.type && !imageFailed;
  const cardName = concealed ? "Hidden" : card.type ?? "Unknown";
  const color = card.type ? CARD_COLORS[card.type] : "#d6d3d1";

  const content = (
    <>
      <div className="face-card-top">
        <span className="face-card-label">Influence</span>
        <span className="face-card-name">{cardName}</span>
      </div>
      <div className="face-card-media">
        {showImage ? (
          <img
            src={getCardAssetPath(card.type as CardType)}
            alt={card.type as string}
            onError={() => setImageFailed(true)}
          />
        ) : (
          <div className="face-card-fallback">
            <span>{cardName}</span>
          </div>
        )}
      </div>
      <div className="face-card-accent" style={{ backgroundColor: color }} />
    </>
  );

  if (interactive) {
    return (
      <button
        type="button"
        className={`face-card${large ? " is-large" : ""}${selected ? " is-selected" : ""}`}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={`face-card${large ? " is-large" : ""}${selected ? " is-selected" : ""}`}>
      {content}
    </div>
  );
}

function InfluenceBadge({
  name,
  hidden,
  revealed
}: {
  name: CardType | null;
  hidden?: boolean;
  revealed?: boolean;
}) {
  return (
    <div className={`influence-badge${hidden ? " is-hidden" : ""}${revealed ? " is-revealed" : ""}`}>
      <span>{hidden ? "Hidden" : name}</span>
    </div>
  );
}

function InvitePanel({ room }: { room: RoomView }) {
  const inviteUrl = `${window.location.origin}/join/${room.inviteCode}`;

  return (
    <section className="panel invite-panel">
      <div className="section-heading">
        <p className="eyebrow">Invite</p>
        <h2>Share this room</h2>
      </div>
      <div className="invite-row">
        <input value={inviteUrl} readOnly />
        <button type="button" onClick={() => navigator.clipboard.writeText(inviteUrl)}>
          Copy link
        </button>
      </div>
      <p className="subtle">Code: {room.inviteCode}</p>
    </section>
  );
}

function PlayerSeat({
  player,
  isCurrentTurn,
  isSelf
}: {
  player: PlayerPublicState;
  isCurrentTurn: boolean;
  isSelf: boolean;
}) {
  return (
    <article className={`player-seat${isCurrentTurn ? " is-active" : ""}${!player.isAlive ? " is-out" : ""}`}>
      <div className="player-seat-top">
        <div>
          <p className="eyebrow">{player.isHost ? "Host" : "Player"}</p>
          <h3>
            {player.name} {isSelf ? "· You" : ""}
          </h3>
        </div>
        <div className="token-pill">{player.coins} coins</div>
      </div>
      <div className="player-seat-cards">
        {player.cards.map((card) => (
          <InfluenceBadge
            key={card.id}
            name={card.type}
            hidden={!card.revealed}
            revealed={card.revealed}
          />
        ))}
      </div>
    </article>
  );
}

function ActionPanel({
  room,
  chosenTarget,
  setChosenTarget
}: {
  room: RoomView;
  chosenTarget: string;
  setChosenTarget: (value: string) => void;
}) {
  const self = room.players.find((player) => player.id === room.selfId);
  const isMyTurn = room.prompt?.type === "action" && room.prompt.playerId === room.selfId;
  const validTargets = room.players.filter((player) => player.id !== room.selfId && player.isAlive);

  if (!self) {
    return null;
  }

  const actions: { type: ActionType; detail: string; requiresTarget?: boolean }[] = [
    { type: "income", detail: "+1 coin" },
    { type: "foreign-aid", detail: "+2 coins" },
    { type: "tax", detail: "Claim Duke" },
    { type: "swap", detail: "Claim Ambassador" },
    { type: "steal", detail: "Claim Captain", requiresTarget: true },
    { type: "assassinate", detail: "3 coins", requiresTarget: true },
    { type: "coup", detail: "7 coins", requiresTarget: true }
  ];

  return (
    <section className="panel">
      <div className="section-heading section-heading-row">
        <div>
          <p className="eyebrow">Turn</p>
          <h2>{isMyTurn ? "Choose an action" : "Waiting for the active player"}</h2>
        </div>
        {self.coins >= 10 ? <span className="warning-chip">Coup required</span> : null}
      </div>

      <label className="field">
        <span>Target player</span>
        <select value={chosenTarget} onChange={(event) => setChosenTarget(event.target.value)}>
          <option value="">Select a player</option>
          {validTargets.map((player) => (
            <option key={player.id} value={player.id}>
              {player.name}
            </option>
          ))}
        </select>
      </label>

      <div className="action-grid">
        {actions.map((action) => (
          <button
            key={action.type}
            type="button"
            className="action-tile"
            disabled={
              !isMyTurn ||
              (action.requiresTarget && !chosenTarget) ||
              (action.type === "assassinate" && self.coins < 3) ||
              (action.type === "coup" && self.coins < 7) ||
              (self.coins >= 10 && action.type !== "coup")
            }
            onClick={() =>
              socket.emit("game:act", {
                type: action.type,
                targetId: action.requiresTarget ? chosenTarget : undefined
              })
            }
          >
            <span>{ACTION_LABELS[action.type]}</span>
            <small>{action.detail}</small>
          </button>
        ))}
      </div>
    </section>
  );
}

function ResponsePanel({ room }: { room: RoomView }) {
  const prompt = room.prompt;

  if (prompt?.type !== "respond" || !room.selfId) {
    return null;
  }

  const isResponder = prompt.eligiblePlayerIds.includes(room.selfId);
  const isActorFacingBlock =
    !!prompt.action.block &&
    prompt.action.actorId === room.selfId &&
    prompt.eligiblePlayerIds.includes(room.selfId);

  if (!isResponder && !isActorFacingBlock) {
    return null;
  }

  return (
    <section className="panel">
      <div className="section-heading">
        <p className="eyebrow">Response</p>
        <h2>{formatActionPrompt(prompt.action, room.players)}</h2>
      </div>
      {isActorFacingBlock ? (
        <div className="inline-actions">
          <button className="bullshit-button" type="button" onClick={() => socket.emit("game:block-challenge")}>
            Bullshit the block
          </button>
          <button className="secondary-button" type="button" onClick={() => socket.emit("game:accept-block")}>
            Accept block
          </button>
        </div>
      ) : (
        <div className="inline-actions">
          <button className="secondary-button" type="button" onClick={() => socket.emit("game:respond", { response: "allow" })}>
            Allow
          </button>
          {prompt.action.canChallenge ? (
            <button className="bullshit-button" type="button" onClick={() => socket.emit("game:respond", { response: "challenge" })}>
              Bullshit
            </button>
          ) : null}
          {BLOCK_OPTIONS[prompt.action.type].map((role) => (
            <button
              key={role}
              type="button"
              onClick={() => socket.emit("game:respond", { response: "block", role })}
            >
              Block with {role}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function RevealPanel({ room }: { room: RoomView }) {
  const prompt = room.prompt;

  if (prompt?.type !== "reveal" || prompt.playerId !== room.selfId) {
    return null;
  }

  return (
    <section className="panel">
      <div className="section-heading">
        <p className="eyebrow">Reveal</p>
        <h2>{prompt.reason}</h2>
      </div>
      <div className="card-choice-grid">
        {room.selfHand
          .filter((card) => !card.revealed)
          .map((card) => (
            <FaceCard
              key={card.id}
              card={card}
              interactive
              onClick={() => socket.emit("game:reveal", { cardId: card.id })}
            />
          ))}
      </div>
    </section>
  );
}

function ExchangePanel({ room }: { room: RoomView }) {
  const prompt = room.prompt;
  const [selected, setSelected] = useState<number[]>([]);

  useEffect(() => {
    setSelected([]);
  }, [prompt]);

  if (prompt?.type !== "exchange" || prompt.playerId !== room.selfId) {
    return null;
  }

  const toggle = (optionIndex: number) => {
    setSelected((current) => {
      const existingIndex = current.indexOf(optionIndex);
      if (existingIndex >= 0) {
        const next = [...current];
        next.splice(existingIndex, 1);
        return next;
      }
      if (current.length >= prompt.keepCount) {
        return current;
      }
      return [...current, optionIndex];
    });
  };

  return (
    <section className="panel">
      <div className="section-heading">
        <p className="eyebrow">Swap Influence</p>
        <h2>Select {prompt.keepCount} card{prompt.keepCount === 1 ? "" : "s"} to keep</h2>
      </div>
      <div className="card-choice-grid">
        {prompt.options.map((card, index) => (
          <FaceCard
            key={`${card}-${index}`}
            card={{ id: `${card}-${index}`, revealed: false, type: card }}
            interactive
            selected={selected.includes(index)}
            onClick={() => toggle(index)}
          />
        ))}
      </div>
      <button
        type="button"
        disabled={selected.length !== prompt.keepCount}
        onClick={() =>
          socket.emit("game:exchange", {
            selected: selected.map((index) => prompt.options[index])
          })
        }
      >
        Confirm cards
      </button>
    </section>
  );
}

export function App() {
  const [room, setRoom] = useState<RoomView>(DEFAULT_ROOM);
  const [name, setName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [error, setError] = useState("");
  const [chosenTarget, setChosenTarget] = useState("");

  useEffect(() => {
    const pathParts = window.location.pathname.split("/").filter(Boolean);
    if (pathParts[0] === "join" && pathParts[1]) {
      setJoinCode(pathParts[1].toUpperCase());
    }
  }, []);

  useEffect(() => {
    const onJoined = (payload: RoomView) => {
      setRoom(payload);
      setError("");
    };
    const onUpdate = (payload: RoomView) => setRoom(payload);
    const onError = (message: string) => setError(message);

    socket.on("room:joined", onJoined);
    socket.on("room:update", onUpdate);
    socket.on("room:error", onError);

    return () => {
      socket.off("room:joined", onJoined);
      socket.off("room:update", onUpdate);
      socket.off("room:error", onError);
    };
  }, []);

  useEffect(() => {
    setChosenTarget("");
  }, [room.currentTurnPlayerId, room.phase]);

  const self = useMemo(
    () => room.players.find((player) => player.id === room.selfId) ?? null,
    [room.players, room.selfId]
  );

  if (!room.selfId) {
    return (
      <main className="landing-shell">
        <section className="landing-card">
          <div className="section-heading">
            <p className="eyebrow">Multiplayer Coup</p>
            <h1>Invite for Coup</h1>
          </div>
          <p className="hero-copy">
            No accounts. Up to four players. Share one link and start playing from separate laptops.
          </p>
          <div className="form-grid">
            <label className="field">
              <span>Display name</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Your name"
                maxLength={20}
              />
            </label>
            <label className="field">
              <span>Invite code</span>
              <input
                value={joinCode}
                onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
                placeholder="Room code"
                maxLength={6}
              />
            </label>
          </div>
          <div className="inline-actions">
            <button type="button" onClick={() => socket.emit("room:create", { name })} disabled={!name.trim()}>
              Create room
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={() => socket.emit("room:join", { code: joinCode, name })}
              disabled={!name.trim() || !joinCode.trim()}
            >
              Join room
            </button>
          </div>
          <div className="landing-card-row">
            {Object.keys(CARD_COLORS).map((card) => (
              <div key={card} className="character-chip">
                {card}
              </div>
            ))}
          </div>
          {error ? <p className="error-text">{error}</p> : null}
        </section>
      </main>
    );
  }

  return (
    <main className="table-shell">
      <section className="table-header">
        <div className="section-heading">
          <p className="eyebrow">Coup Table</p>
          <h1>{getBannerText(room.prompt, room.players)}</h1>
        </div>
        <div className="header-meta">
          <span className="token-pill">{room.players.length}/4 players</span>
          <span className="token-pill">{room.deckCount} cards left</span>
        </div>
      </section>

      {room.phase === "lobby" ? <InvitePanel room={room} /> : null}

      <section className="table-layout">
        <div className="primary-column">
          <section className="panel">
            <div className="section-heading">
              <p className="eyebrow">Players</p>
              <h2>Table state</h2>
            </div>
            <div className="player-grid">
              {room.players.map((player) => (
                <PlayerSeat
                  key={player.id}
                  player={player}
                  isCurrentTurn={room.currentTurnPlayerId === player.id}
                  isSelf={room.selfId === player.id}
                />
              ))}
            </div>
          </section>

          {room.phase === "game" ? (
            <>
              <ActionPanel
                room={room}
                chosenTarget={chosenTarget}
                setChosenTarget={setChosenTarget}
              />
              <ResponsePanel room={room} />
              <RevealPanel room={room} />
              <ExchangePanel room={room} />
            </>
          ) : null}
        </div>

        <aside className="secondary-column">
          <section className="panel hand-panel">
            <div className="section-heading section-heading-row">
              <div>
                <p className="eyebrow">Your cards</p>
                <h2>{self?.name}</h2>
              </div>
              <span className="token-pill">{self?.coins ?? 0} coins</span>
            </div>
            <div className="hero-hand-grid">
              {room.selfHand.map((card) => (
                <FaceCard key={card.id} card={card} large />
              ))}
            </div>
            <p className="subtle">
              Add card images in `public/card-faces` later. Until then, these fall back to clean text cards.
            </p>
          </section>

          {room.phase === "lobby" ? (
            <section className="panel">
              <div className="section-heading">
                <p className="eyebrow">Lobby</p>
                <h2>Waiting to start</h2>
              </div>
              <p className="subtle">Minimum 2 players. Maximum 4 players in this version.</p>
              {self?.isHost ? (
                <button type="button" onClick={() => socket.emit("room:start")}>
                  Start game
                </button>
              ) : (
                <p className="subtle">Only the host can start the table.</p>
              )}
            </section>
          ) : null}

          {room.phase === "finished" ? (
            <section className="panel">
              <div className="section-heading">
                <p className="eyebrow">Winner</p>
                <h2>{room.players.find((player) => player.id === room.winnerId)?.name}</h2>
              </div>
            </section>
          ) : null}

          <section className="panel">
            <div className="section-heading">
              <p className="eyebrow">Feed</p>
              <h2>Recent actions</h2>
            </div>
            <div className="log-list">
              {room.log.map((entry) => (
                <div key={entry.id} className="log-entry">
                  {entry.message}
                </div>
              ))}
            </div>
          </section>
        </aside>
      </section>

      {error ? <div className="error-toast">{error}</div> : null}
    </main>
  );
}
