import {
  type CSSProperties,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type * as Y from "yjs";
import { setEditor } from "../shared/blame";
import {
  addElement,
  addSlide,
  addSlides,
  deckTitle,
  defaultElement,
  deleteElement,
  deleteSlide,
  duplicateElement,
  duplicateSlide,
  type ElementType,
  getElement,
  moveSlide,
  newId,
  readDeck,
  setDeckTitle,
  setNotes,
  shownSlides,
  type Slide,
  updateElement,
  withDefaults,
} from "../shared/deck";
import { readPptx } from "../shared/importPptx";
import { markMine, NAME_KEY, MINE_KEY, readMine } from "../shared/mine";
import { listProposals, type Proposal } from "../shared/proposals";
import { describeTransition, type Transition } from "../shared/transitions";
import { type AnimationStep, describeAnimations } from "../shared/animations";
import { listRequests } from "../shared/requests";
import { createUndoManager } from "../shared/undo";
import { listVersionFields, listVersions } from "../shared/versions";
import { AgentsPanel, showAgentsPanel } from "./AgentsPanel";
import { ConnectClaude } from "./ConnectClaude";
import { DeckMenu } from "./DeckMenu";
import { AnimationBadges, AnimationPane, startOf } from "./AnimationPane";
import { AnimationPlayer } from "./AnimationPlayer";
import { BoxHistory } from "./BoxHistory";
import { addImage, uploadImage } from "./images";
import { Icon } from "./Icon";
import { Inspector, NAMES, SlideSettings } from "./Inspector";
import { LAYOUTS } from "./layouts";
import { LintPanel } from "./LintPanel";
import {
  baseSlide,
  previewSlide,
  targetIds,
  touchedSlides,
} from "../shared/preview";
import { ArrivalNotes, LiveStrip, OnSlide, useArrivals } from "./LiveActivity";
import { RequestsPanel } from "./RequestsPanel";
import { ReviewPanel } from "./ReviewPanel";
import { nextSize, Ribbon } from "./Ribbon";
import { KeepWhileHidden, SidePanel } from "./SidePanel";
import { SlideHistory } from "./SlideHistory";
import {
  claudeTabLive,
  type SideTab,
  tabAfterSelect,
  workingAgents,
} from "./sideTabs";
import { SlideCanvas } from "./SlideCanvas";
import { slideViews } from "./slideViews";
import { Slideshow } from "./Slideshow";
import { TransitionPlayer } from "./TransitionPlayer";
import {
  filterSuggestions,
  readFilter,
  saveFilter,
  type SuggestionFilter,
} from "./suggestionFilter";
import { TablesPanel } from "./TablesPanel";
import { isForTheBox, slideAfterKey } from "./editorKeys";
import { ErrorBoundary } from "./ErrorBoundary";
import { type Connection, type Person, useDeck } from "./useDeck";
import { VersionsPanel } from "./VersionsPanel";

const LINT_COLOR = "#dc2626";
// Dark enough for white names on them to be readable.
const PEOPLE_COLORS = ["#2563eb", "#047857", "#dc2626", "#7c3aed", "#0e7490"];

function loadMe(): Person {
  const saved = sessionStorage.getItem("redline-me");
  if (saved) return JSON.parse(saved) as Person;
  return {
    name: `Guest ${Math.floor(100 + Math.random() * 900)}`,
    color: PEOPLE_COLORS[Math.floor(Math.random() * PEOPLE_COLORS.length)],
  };
}

export function App() {
  const deckId = new URLSearchParams(location.search).get("deck") ?? "demo";
  const { connection, peers, revision, online } = useDeck(deckId);
  const title = connection ? deckTitle(connection.doc, deckId) : deckId;
  const [me, setMe] = useState(loadMe);
  const [mine, setMine] = useState(() => readMine(localStorage));
  // Opens on Claude, where suggestions wait; picking a box brings up Format.
  // Kept here so the header's agent chips can bring the Agents panel up from
  // any tab.
  const [tab, setTab] = useState<SideTab>("claude");
  const showAgents = () => {
    flushSync(() => setTab("claude"));
    showAgentsPanel();
  };

  useEffect(
    () => sessionStorage.setItem("redline-me", JSON.stringify(me)),
    [me],
  );

  useEffect(() => {
    document.title = `${title} · Redline`;
  }, [title]);

  // Allowing an app in another tab marks it as mine there.
  useEffect(() => {
    const onStorage = (e: StorageEvent) =>
      e.key === MINE_KEY && setMine(readMine(localStorage));
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  return (
    <div className="app">
      {/* There before it has anything to say: screen readers only announce
          changes to a status that's already on the page. */}
      <div
        className={connection && !online ? "offline" : undefined}
        role="status"
      >
        {connection &&
          !online &&
          "Offline, reconnecting. Your changes are kept in this tab."}
      </div>
      <header>
        <div className="brand">
          <img src="/logo.svg" alt="" width={26} height={26} />
          <strong>Redline</strong>
        </div>
        <DeckMenu
          deckId={deckId}
          title={title}
          onRename={
            connection ? (name) => setDeckTitle(connection.doc, name) : null
          }
        />
        <div className="people">
          <LiveStrip
            onShowAgents={showAgents}
            peers={peers}
            slideIds={
              connection
                ? shownSlides(connection.doc).map((s) => s.get("id") as string)
                : []
            }
          />
          <input
            className="me"
            style={{ borderColor: me.color }}
            value={me.name}
            onChange={(e) => {
              setMe({ ...me, name: e.target.value });
              localStorage.setItem(NAME_KEY, e.target.value);
            }}
            title="Your name"
          />
        </div>
        <ConnectClaude
          me={me.name}
          deckId={deckId}
          deckTitle={title}
          mine={mine}
          onMine={(name, isMine) =>
            setMine(markMine(localStorage, name, isMine))
          }
        />
      </header>
      {connection ? (
        <ErrorBoundary>
          <Editor
            deckId={deckId}
            connection={connection}
            revision={revision}
            peers={peers}
            me={me}
            mine={mine}
            tab={tab}
            setTab={setTab}
          />
        </ErrorBoundary>
      ) : (
        <p className="loading">Connecting…</p>
      )}
    </div>
  );
}

function Editor({
  deckId,
  connection,
  revision,
  peers,
  me,
  mine,
  tab,
  setTab,
}: {
  deckId: string;
  connection: Connection;
  revision: number;
  peers: ReturnType<typeof useDeck>["peers"];
  me: Person;
  mine: string[];
  tab: SideTab;
  setTab: (tab: SideTab) => void;
}) {
  const { doc, provider } = connection;
  const [views] = useState(slideViews);
  // Only worked out again when the document changes, not on every pointer
  // move from someone's presence.
  const { deck, proposals, issues, thumbnails, newIssues } = useMemo(() => {
    const deck = readDeck(doc);
    return {
      deck,
      proposals: listProposals(doc),
      ...views(deck),
    };
    // `revision` stands in for the document's contents.
  }, [doc, revision, views]);
  const requests = useMemo(() => listRequests(doc), [doc, revision]);
  const [slideId, setSlideId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // For a box a person picks or adds. Boxes picked for them, like the one a
  // check points at, use setSelectedId so their tab stays put.
  const selectBox = (id: string | null) => {
    setTab(tabAfterSelect(tab, selectedId, id));
    setSelectedId(id);
  };
  // The proposal as its review card shows it, with only the ticked parts.
  const [previewed, setPreviewed] = useState<Proposal | null>(null);
  // Which of the previewed proposal's slides to show; null for the one open,
  // if it touches it.
  const [previewSlideId, setPreviewSlideId] = useState<string | null>(null);
  const [filter, setFilter] = useState(() => readFilter(localStorage));
  const changeFilter = (next: SuggestionFilter) => {
    setFilter(next);
    saveFilter(localStorage, next);
  };

  const slide =
    deck.slides.find((s) => s.id === slideId) ?? deck.slides[0] ?? null;
  const selected = slide?.elements.find((el) => el.id === selectedId) ?? null;
  const slideIndex = slide ? deck.slides.indexOf(slide) : -1;

  // A transition playing on the canvas, as a preview.
  const [playing, setPlaying] = useState<{
    from: Slide | null;
    to: Slide;
    transition: Transition;
    key: number;
  } | null>(null);
  // From the slide before it, or from black before the first slide.
  const playTransition = (
    to: Slide,
    transition = to.transition,
    from: Slide | null = deck.slides[
      deck.slides.findIndex((s) => s.id === to.id) - 1
    ] ?? null,
  ) => setPlaying({ from, to, transition, key: (playing?.key ?? 0) + 1 });

  // A slide's animations playing on the canvas, as a preview.
  const [animating, setAnimating] = useState<{
    slide: Slide;
    click: number;
    t: number;
    key: number;
  } | null>(null);
  const playAnimations = (target: Slide, fromStep = 0) =>
    setAnimating({
      slide: target,
      ...startOf(target, fromStep),
      key: (animating?.key ?? 0) + 1,
    });
  // One effect alone, as the picker previews it.
  const previewStep = (target: Slide, step: AnimationStep) =>
    playAnimations({
      ...target,
      animations: [{ ...step, trigger: "withPrevious", delay: 0 }],
    });
  const animationPane = (target: Slide) => (
    <AnimationPane
      doc={doc}
      slide={target}
      selectedId={selectedId}
      onSelect={selectBox}
      onPlay={(step) => playAnimations(target, step)}
      onPreview={(step) => previewStep(target, step)}
    />
  );

  // Edits made here are credited to this person in each box's history.
  useEffect(() => setEditor(doc, me), [doc, me]);

  useEffect(() => {
    provider.setAwarenessField("user", me);
    provider.setAwarenessField("slideId", slide?.id);
    provider.setAwarenessField("selectedId", selected?.id ?? null);
  }, [provider, me, slide?.id, selected?.id]);

  // Made in an effect, not useMemo, so it's never one that a cleanup already
  // destroyed (React runs cleanups an extra time in development).
  const [undo, setUndo] = useState<Y.UndoManager | null>(null);
  useEffect(() => {
    const manager = createUndoManager(doc);
    setUndo(manager);
    return () => manager.destroy();
  }, [doc]);

  // The slide the slide show is on, while it's open.
  const [presenting, setPresenting] = useState<number | null>(null);
  // With no slides there's no show to close, and while it's open the editor's
  // keys are off, so they'd stay off.
  if (presenting !== null && deck.slides.length === 0) setPresenting(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The slide show has its own keys.
      if (presenting !== null) return;
      if (e.key === "F5") {
        e.preventDefault();
        setPresenting(e.shiftKey ? Math.max(0, slideIndex) : 0);
        return;
      }
      // Inputs and text boxes keep their own keys, including their own undo.
      if ((e.target as HTMLElement).closest("input, textarea")) return;
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && (key === "z" || key === "y")) {
        e.preventDefault();
        if (key === "y" || e.shiftKey) undo?.redo();
        else undo?.undo();
        return;
      }
      if (!isForTheBox(e.target as HTMLElement)) return;
      if (e.key === "Escape") setSelectedId(null);
      // Only a box on the open slide: after going to another slide, Delete
      // mustn't remove a box nobody can see.
      const box = selected ? getElement(doc, selected.id) : null;
      if (!box) return;
      if ((e.ctrlKey || e.metaKey) && key === "d") {
        e.preventDefault();
        selectBox(duplicateElement(doc, box.id));
      }
      if ((e.ctrlKey || e.metaKey) && key === "b") {
        e.preventDefault();
        updateElement(doc, box.id, { bold: !box.bold });
      }
      if ((e.ctrlKey || e.metaKey) && key === "i") {
        e.preventDefault();
        updateElement(doc, box.id, { italic: !box.italic });
      }
      if ((e.ctrlKey || e.metaKey) && key === "u") {
        e.preventDefault();
        updateElement(doc, box.id, { underline: !box.underline });
      }
      if ((e.ctrlKey || e.metaKey) && (key === "]" || key === "[")) {
        e.preventDefault();
        updateElement(doc, box.id, {
          fontSize: nextSize(box.fontSize, key === "]"),
        });
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        deleteElement(doc, box.id);
        setSelectedId(null);
      }
      const step = e.shiftKey ? 10 : 1;
      const nudge: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      if (nudge[e.key]) {
        e.preventDefault();
        const [dx, dy] = nudge[e.key];
        updateElement(doc, box.id, { x: box.x + dx, y: box.y + dy });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc, undo, selected?.id, presenting, slideIndex, tab]);

  const pending = proposals.filter((p) => p.status === "pending");
  // Pending suggestions someone has had the Claude tab open for.
  const [seenIds, setSeenIds] = useState<ReadonlySet<string>>(new Set());
  if (tab === "claude" && pending.some((p) => !seenIds.has(p.id)))
    setSeenIds(new Set(pending.map((p) => p.id)));
  const claudeLive = claudeTabLive(
    tab,
    pending.map((p) => p.id),
    seenIds,
    workingAgents(peers),
  );
  // Once decided, a proposal's card goes away without a mouseleave, so only
  // preview it while it's still pending.
  const previewing =
    previewed && pending.some((p) => p.id === previewed.id) ? previewed : null;
  // Forget it too, or undoing the decision would bring back a preview that
  // nothing is hovering.
  if (previewed !== null && !previewing) setPreviewed(null);
  const shownPending = filterSuggestions(
    deck,
    pending,
    filter,
    mine,
    slide?.id ?? null,
  );
  const highlights: Record<string, string> = {};
  for (const issue of issues) highlights[issue.elementId] = LINT_COLOR;
  for (const p of shownPending)
    for (const id of targetIds(p.op)) highlights[id] = p.agent.color;
  const touched = previewing ? touchedSlides(deck, previewing.op) : [];
  const shownStep =
    touched.find((t) => t.id === previewSlideId) ??
    touched.find((t) => t.id === slide?.id) ??
    touched[0] ??
    null;
  const shownBase = shownStep ? baseSlide(deck, shownStep.id) : null;
  const preview =
    previewing && shownBase ? previewSlide(shownBase, previewing.op) : null;
  const previewHighlights: Record<string, string> = {};
  for (const id of previewing ? targetIds(previewing.op) : [])
    previewHighlights[id] = previewing!.agent.color;
  // A proposal can be previewed on a slide other than the open one.
  const shown = preview && shownBase ? shownBase : slide;
  const arrivals = useArrivals(proposals, deck);
  const landedOn = new Map(
    arrivals.flatMap((a) => a.slides.map((s) => [s.id, a.color])),
  );
  // Only whose counts here: with "this slide" too, every other slide's badge
  // would go, and the badges are how people find suggestions elsewhere.
  const waitingBySlide = new Map<string, Proposal[]>();
  const badged = filterSuggestions(
    deck,
    pending,
    { ...filter, thisSlide: false },
    mine,
    null,
  );
  for (const p of badged)
    for (const t of touchedSlides(deck, p.op))
      waitingBySlide.set(t.id, [...(waitingBySlide.get(t.id) ?? []), p]);
  // The filter is remembered between visits, so say what it hides wherever
  // the Claude tab isn't open, not only inside it.
  const hiddenByFilter = pending.length - badged.length;

  const add = (type: ElementType) => {
    if (!slide) return;
    selectBox(addElement(doc, slide.id, { type }));
  };

  const imageInput = useRef<HTMLInputElement>(null);
  const pptxInput = useRef<HTMLInputElement>(null);
  const [importNote, setImportNote] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  // Picking from the menu or Escape puts focus back on its button rather than
  // dropping it to the top of the page with the menu. History then gives it
  // back there too when it closes.
  const closeMenu = () => {
    setMenuOpen(false);
    menuButton.current?.focus();
  };
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  // Each saved version is unpacked the first time it's read, which takes a
  // while on a big deck, so not until they're shown: the Versions tab unpacks
  // them one at a time, and a slide's history all of them as it opens.
  const showVersions = tab === "versions";
  const versionFields = useMemo(
    () => (showVersions ? listVersionFields(doc) : []),
    [doc, revision, showVersions],
  );
  const showHistory = historyOf !== null;
  const versions = useMemo(
    () => (showHistory ? listVersions(doc) : []),
    [doc, revision, showHistory],
  );
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);

  // The slide menu closes on any click outside it, or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeMenu();
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const addPicture = async (file: File) => {
    if (!slide) return;
    const id = await addImage(doc, slide.id, file);
    if (id) selectBox(id);
    else setImportNote(`${file.name} isn't a PNG, JPEG, GIF or WebP picture.`);
  };

  const importDeck = async (file: File) => {
    setImportNote(`Importing ${file.name}…`);
    try {
      const { slides, skipped } = await readPptx(
        await file.arrayBuffer(),
        (bytes) => uploadImage(new Blob([bytes as BlobPart])),
      );
      const ids = addSlides(
        doc,
        slides,
        slideIndex + 1,
        `Imported from ${file.name}`,
      );
      if (ids[0]) setSlideId(ids[0]);
      const left = Object.entries(skipped).map(
        ([kind, n]) => `${n} ${kind}${n === 1 ? "" : "s"}`,
      );
      setImportNote(
        `Added ${ids.length} slide${ids.length === 1 ? "" : "s"} from ${file.name}.` +
          (left.length ? ` Left out: ${left.join(", ")}.` : ""),
      );
    } catch {
      setImportNote(`Couldn't read ${file.name} as a PowerPoint file.`);
    }
  };

  const openFiles = (files: FileList | File[]) => {
    for (const file of files) {
      if (/\.pptx$/i.test(file.name)) void importDeck(file);
      else if (file.type.startsWith("image/")) void addPicture(file);
    }
  };

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea")) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length === 0) return;
      e.preventDefault();
      openFiles(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  const newSlide = (layout: number) =>
    setSlideId(
      addSlide(doc, {
        index: slide ? slideIndex + 1 : undefined,
        elements: LAYOUTS[layout].boxes.map((box) =>
          withDefaults({ ...defaultElement("text"), ...box, id: newId() }),
        ),
        note: "Added",
      }),
    );
  const duplicateCurrent = () =>
    slide && setSlideId(duplicateSlide(doc, slide.id));
  const deleteCurrent = () => {
    if (!slide || deck.slides.length < 2) return;
    deleteSlide(doc, slide.id);
    setSlideId(
      deck.slides[slideIndex + 1]?.id ??
        deck.slides[slideIndex - 1]?.id ??
        null,
    );
  };

  const view = (
    <>
      <Ribbon
        doc={doc}
        slide={slide}
        slideCount={deck.slides.length}
        selected={selected}
        undo={undo}
        exportHref={`/api/decks/${deckId}/export.pptx`}
        onAdd={add}
        onPickImage={() => imageInput.current?.click()}
        onPickPptx={() => pptxInput.current?.click()}
        onNewSlide={newSlide}
        onDuplicateSlide={duplicateCurrent}
        onDeleteSlide={deleteCurrent}
        onPresent={(fromStart) =>
          setPresenting(fromStart ? 0 : Math.max(0, slideIndex))
        }
      />
      <input
        ref={imageInput}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void addPicture(file);
        }}
      />
      <input
        ref={pptxInput}
        type="file"
        accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void importDeck(file);
        }}
      />
      <div className="editor">
        <aside className="slides" aria-label="Slides">
          <div className="slides-head">
            <span>Slides</span>
            <span className="count">{deck.slides.length}</span>
          </div>
          <div className="slide-list">
            {deck.slides.map((s, i) => {
              const waiting = waitingBySlide.get(s.id) ?? [];
              const flagged = issues.filter((issue) => issue.slideId === s.id);
              const current = s.id === slide?.id;
              const here = peers.filter((p) => p.slideId === s.id);
              // Ringed in the color of an agent working on it, or flashed in
              // the color of one whose suggestion just landed on it.
              const agentHere = here.find((p) => p.agent);
              const landed = landedOn.get(s.id);
              const ring = landed ?? agentHere?.user?.color;
              return (
                <div
                  key={s.id}
                  className={`thumb${current ? " current" : ""}${dropAt === i ? " drop-before" : ""}${dropAt === i + 1 && i === deck.slides.length - 1 ? " drop-after" : ""}${ring ? " agent-on" : ""}${landed ? " landed" : ""}`}
                  style={
                    ring ? ({ "--ring": ring } as CSSProperties) : undefined
                  }
                  onClick={() => setSlideId(s.id)}
                  draggable
                  onDragStart={(e) => {
                    setDragId(s.id);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragOver={(e) => {
                    if (!dragId) return;
                    e.preventDefault();
                    const box = e.currentTarget.getBoundingClientRect();
                    setDropAt(e.clientY < box.top + box.height / 2 ? i : i + 1);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragId && dropAt !== null) {
                      const from = deck.slides.findIndex(
                        (x) => x.id === dragId,
                      );
                      moveSlide(
                        doc,
                        dragId,
                        dropAt > from ? dropAt - 1 : dropAt,
                      );
                      setSlideId(dragId);
                    }
                    setDragId(null);
                    setDropAt(null);
                  }}
                  onDragEnd={() => {
                    setDragId(null);
                    setDropAt(null);
                  }}
                >
                  <span className="number">{i + 1}</span>
                  {/* Not a <button>: Firefox won't start a drag on one, and
                      the image is what people drag. Only the open slide is a
                      Tab stop; the arrow keys go through the rest. */}
                  <div
                    className="thumb-image"
                    role="button"
                    tabIndex={current ? 0 : -1}
                    aria-label={`Slide ${i + 1}`}
                    aria-current={current}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSlideId(s.id);
                        return;
                      }
                      const to = slideAfterKey(e.key, i, deck.slides.length);
                      if (to === null) return;
                      e.preventDefault();
                      setSlideId(deck.slides[to].id);
                      const thumbs = e.currentTarget
                        .closest(".slide-list")
                        ?.querySelectorAll<HTMLElement>(".thumb-image");
                      thumbs?.[to]?.focus();
                    }}
                    dangerouslySetInnerHTML={{ __html: thumbnails[i] }}
                  />
                  {s.transition.type !== "none" && (
                    <button
                      className="transition-mark"
                      title={`Transition: ${describeTransition(s.transition)}. Click to play it.`}
                      aria-label={`Play this slide's transition: ${describeTransition(s.transition)}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSlideId(s.id);
                        playTransition(s);
                      }}
                    >
                      <Icon name="transition" />
                    </button>
                  )}
                  {s.animations.length > 0 && (
                    <button
                      className="animation-mark"
                      title={`Animations: ${describeAnimations(s.animations)}. Click to play them.`}
                      aria-label={`Play this slide's animations: ${describeAnimations(s.animations)}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSlideId(s.id);
                        playAnimations(s);
                      }}
                    >
                      <Icon name="animation" />
                    </button>
                  )}
                  {flagged.length > 0 && (
                    <button
                      className="flag"
                      onClick={() => setTab("checks")}
                      title={flagged.map((x) => x.message).join("\n")}
                      aria-label={`${flagged.length} check${flagged.length === 1 ? "" : "s"} on slide ${i + 1}`}
                    >
                      !
                    </button>
                  )}
                  {waiting.length > 0 && (
                    <button
                      className="badge"
                      style={{ background: waiting[0].agent.color }}
                      title="Suggestions waiting"
                      aria-label={`${waiting.length} suggestion${waiting.length === 1 ? "" : "s"} waiting on slide ${i + 1}`}
                      onClick={() => setTab("claude")}
                    >
                      {waiting.length}
                    </button>
                  )}
                  <OnSlide peers={here} />
                  {current && (
                    <button
                      ref={menuButton}
                      className="slide-menu-button"
                      title="Slide actions"
                      aria-label="Slide actions"
                      aria-expanded={menuOpen}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenuOpen(!menuOpen);
                      }}
                    >
                      <Icon name="more" />
                    </button>
                  )}
                  {current && menuOpen && (
                    <div
                      className="menu"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeMenu();
                      }}
                    >
                      <button
                        disabled={i === 0}
                        onClick={() => {
                          moveSlide(doc, s.id, i - 1);
                          setSlideId(s.id);
                        }}
                      >
                        <Icon name="up" /> Move up
                      </button>
                      <button
                        disabled={i === deck.slides.length - 1}
                        onClick={() => {
                          moveSlide(doc, s.id, i + 1);
                          setSlideId(s.id);
                        }}
                      >
                        <Icon name="down" /> Move down
                      </button>
                      <button onClick={duplicateCurrent}>
                        <Icon name="copy" /> Duplicate
                      </button>
                      <button onClick={() => setHistoryOf(s.id)}>
                        <Icon name="history" /> History
                      </button>
                      <button
                        className="danger"
                        disabled={deck.slides.length === 1}
                        onClick={deleteCurrent}
                      >
                        <Icon name="trash" /> Delete
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>

        <main
          className="canvas-area"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            openFiles(e.dataTransfer.files);
          }}
        >
          {shown ? (
            <SlideCanvas
              doc={doc}
              slide={shown}
              preview={preview}
              highlights={previewing ? previewHighlights : highlights}
              peers={peers}
              awareness={provider.awareness}
              selectedId={shown === slide ? selectedId : null}
              onSelect={selectBox}
              onPointer={(point) =>
                provider.setAwarenessField("pointer", point)
              }
              overlay={
                playing ? (
                  <TransitionPlayer
                    key={playing.key}
                    from={playing.from}
                    to={playing.to}
                    transition={playing.transition}
                    onDone={() => setPlaying(null)}
                  />
                ) : animating ? (
                  <AnimationPlayer
                    key={animating.key}
                    slide={animating.slide}
                    click={animating.click}
                    t={animating.t}
                    through="end"
                    onDone={() => setAnimating(null)}
                  />
                ) : (
                  tab === "format" &&
                  !preview && <AnimationBadges slide={shown} />
                )
              }
            />
          ) : (
            <p className="hint">This deck has no slides yet.</p>
          )}
          <ArrivalNotes
            arrivals={arrivals}
            onShow={setSlideId}
            onMore={() => setTab("claude")}
          />
          {previewing && (
            <p
              className="preview-note"
              style={{ color: previewing.agent.color }}
            >
              Previewing {previewing.agent.name}'s suggestion
              {touched.length > 1 &&
                shownStep &&
                ` · ${shownStep.isNew ? "new " : ""}slide ${shownStep.number} (${touched.indexOf(shownStep) + 1} of ${touched.length})`}
            </p>
          )}
          {slide && (
            <textarea
              className="notes"
              aria-label="Speaker notes"
              placeholder="Click to add speaker notes"
              value={slide.notes}
              onChange={(e) => setNotes(doc, slide.id, e.target.value)}
            />
          )}
        </main>

        <SidePanel
          tab={tab}
          onTab={setTab}
          tabs={[
            {
              id: "format",
              label: "Format",
              content: selected ? (
                <>
                  <Inspector
                    doc={doc}
                    el={selected}
                    tables={deck.tables}
                    onSelect={selectBox}
                  />
                  {slide && animationPane(slide)}
                  <BoxHistory doc={doc} el={selected} proposals={proposals} />
                </>
              ) : (
                slide && (
                  <>
                    <SlideSettings
                      doc={doc}
                      slide={slide}
                      onPlay={(transition) => playTransition(slide, transition)}
                    />
                    {animationPane(slide)}
                  </>
                )
              ),
            },
            {
              id: "claude",
              label: "Claude",
              count: pending.length,
              tone: "waiting",
              live: claudeLive,
              content: (
                <>
                  <AgentsPanel
                    deckId={deckId}
                    peers={peers}
                    slideIds={deck.slides.map((s) => s.id)}
                    proposals={proposals}
                    onShow={setSlideId}
                  />
                  <RequestsPanel
                    doc={doc}
                    deck={deck}
                    requests={requests}
                    proposals={proposals}
                    me={me.name}
                    mine={mine}
                    slide={slide}
                    selected={selected}
                    peers={peers}
                    onShow={(r) =>
                      r.scope.slideId && setSlideId(r.scope.slideId)
                    }
                  />
                  <ReviewPanel
                    doc={doc}
                    deck={deck}
                    proposals={proposals}
                    requests={requests}
                    peers={peers}
                    me={me.name}
                    mine={mine}
                    slideId={slide?.id ?? null}
                    filter={filter}
                    onFilter={changeFilter}
                    shown={
                      previewing && shownStep
                        ? { proposalId: previewing.id, slideId: shownStep.id }
                        : null
                    }
                    onPlay={(from, to, transition) =>
                      playTransition(to, transition, from)
                    }
                    onPlayAnimations={(s) => playAnimations(s)}
                    newIssues={newIssues}
                    onPreview={(p) => {
                      setPreviewed(p);
                      setPreviewSlideId(null);
                    }}
                    onShow={(p, id) => {
                      const target =
                        id ??
                        touchedSlides(deck, p.op).find((t) => !t.isNew)?.id;
                      if (!target) return;
                      setPreviewSlideId(target);
                      if (deck.slides.some((s) => s.id === target))
                        setSlideId(target);
                    }}
                  />
                </>
              ),
            },
            {
              id: "checks",
              label: "Checks",
              count: issues.length,
              tone: "bad",
              content: (
                <LintPanel
                  doc={doc}
                  issues={issues}
                  onShow={(issue) => {
                    setSlideId(issue.slideId);
                    setSelectedId(issue.elementId);
                  }}
                />
              ),
            },
            {
              id: "tables",
              label: "Tables",
              content: <TablesPanel doc={doc} tables={deck.tables} />,
            },
            {
              id: "versions",
              label: "Versions",
              content: (
                <VersionsPanel
                  doc={doc}
                  deckId={deckId}
                  deck={deck}
                  versions={versionFields}
                  proposals={proposals}
                  me={me.name}
                  slideNumber={slide ? slideIndex + 1 : null}
                  onSlideHistory={() => slide && setHistoryOf(slide.id)}
                />
              ),
            },
          ]}
        />
        {historyOf && (
          <SlideHistory
            doc={doc}
            deck={deck}
            versions={versions}
            proposals={proposals}
            slideId={historyOf}
            me={me.name}
            onClose={() => setHistoryOf(null)}
          />
        )}
      </div>
      <footer className="status-bar">
        <span>
          {slide
            ? `Slide ${slideIndex + 1} of ${deck.slides.length}`
            : "No slides"}
        </span>
        {selected && <span>{NAMES[selected.type]} selected</span>}
        {issues.length > 0 && (
          <button className="status-issues" onClick={() => setTab("checks")}>
            {issues.length} check{issues.length === 1 ? "" : "s"} to look at
          </button>
        )}
        {hiddenByFilter > 0 && (
          <button className="status-issues" onClick={() => setTab("claude")}>
            {hiddenByFilter} suggestion{hiddenByFilter === 1 ? "" : "s"} hidden
            by your filter
          </button>
        )}
        {importNote && <span className="status-note">{importNote}</span>}
        <span className="status-spacer" />
        <span>
          {selected
            ? "Double-click or press Enter to edit its text"
            : "F5 to present"}
        </span>
      </footer>
    </>
  );
  // The editor behind a slide show isn't redrawn while it plays, so agents at
  // work don't make its transitions stutter.
  const showing = presenting !== null && deck.slides.length > 0;
  return (
    <div className="workspace">
      <KeepWhileHidden hidden={showing}>{view}</KeepWhileHidden>
      {showing && (
        <Slideshow
          slides={deck.slides}
          start={presenting}
          onClose={() => setPresenting(null)}
        />
      )}
    </div>
  );
}
