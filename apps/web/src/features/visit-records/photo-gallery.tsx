"use client";

// Visit photos: thumbnails that open full size in a viewer on this page.
// A photo whose file is missing (older uploads made before photos were
// stored in the clinic database) shows "Image unavailable" instead of
// broken-image alt text. Files come from /api/visit-photos/<id>, which
// checks permission on every request.
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ImageOff, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/lib/action-result";
import { cn } from "@/lib/utils";
import { RecordFooter } from "./record-actions";

type Action = (state: ActionResult | null, form: FormData) => Promise<ActionResult>;

export interface GalleryPhoto {
  id: string;
  alt: string;
  bodyArea: string | null;
  caption: string | null;
  meta: string;
  width: number;
  height: number;
  removed: string | null;
  remove?: Action;
}

function Thumb({ photo, onOpen }: { photo: GalleryPhoto; onOpen: () => void }) {
  const [failed, setFailed] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  // An image that failed before React took over the page fires no onError: check once.
  useEffect(() => {
    if (img.current?.complete && img.current.naturalWidth === 0) setFailed(true);
  }, []);
  if (photo.removed) {
    return <div className="flex aspect-square items-center justify-center rounded-lg border bg-muted text-caption text-muted-foreground">Removed</div>;
  }
  if (failed) {
    return (
      <div className="flex aspect-square flex-col items-center justify-center gap-1 rounded-lg border border-dashed bg-muted/50 p-2 text-center text-caption text-muted-foreground">
        <ImageOff className="size-5" aria-hidden />
        Image unavailable
      </div>
    );
  }
  return (
    <button type="button" onClick={onOpen} className="group block w-full overflow-hidden rounded-lg border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {/* eslint-disable-next-line @next/next/no-img-element -- private, permission-checked image; next/image would cache it on the server */}
      <img
        ref={img}
        src={`/api/visit-photos/${photo.id}?size=thumb`}
        alt={photo.alt}
        width={photo.width}
        height={photo.height}
        loading="lazy"
        onError={() => setFailed(true)}
        className="aspect-square h-auto w-full max-w-full object-cover transition-transform group-hover:scale-[1.03]"
      />
    </button>
  );
}

/** The full-size photo in the viewer: a spinner while it loads, a note if the file is missing. */
function FullPhoto({ photo }: { photo: GalleryPhoto }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  if (state === "failed") {
    return (
      <p className="flex flex-col items-center gap-2 text-small text-white/80">
        <ImageOff className="size-8" aria-hidden /> Image unavailable: the file for this photo is missing.
      </p>
    );
  }
  return (
    <>
      {state === "loading" && <Loader2 className="absolute size-8 animate-spin text-white/70" aria-label="Loading photo" />}
      {/* eslint-disable-next-line @next/next/no-img-element -- private, permission-checked image */}
      <img
        src={`/api/visit-photos/${photo.id}`}
        alt={photo.alt}
        onLoad={() => setState("ready")}
        onError={() => setState("failed")}
        className={cn("max-h-full max-w-full rounded-md object-contain transition-opacity", state === "loading" && "opacity-0")}
      />
    </>
  );
}

export function PhotoGallery({ photos }: { photos: GalleryPhoto[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const viewable = photos.filter((p) => !p.removed);
  const current = open == null ? null : viewable[open];
  const step = useCallback((d: number) => setOpen((i) => (i == null ? i : (i + d + viewable.length) % viewable.length)), [viewable.length]);

  useEffect(() => {
    if (open == null) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
      if (e.key === "ArrowRight") step(1);
      if (e.key === "ArrowLeft") step(-1);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [open, step]);

  if (photos.length === 0) return <p className="text-small text-muted-foreground">No photos for this visit.</p>;

  return (
    <>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-2 [&>li]:min-w-0">
        {photos.map((ph) => (
          <li key={ph.id} className={cn("grid content-start gap-1.5", ph.removed && "opacity-60")}>
            <Thumb photo={ph} onOpen={() => setOpen(viewable.findIndex((v) => v.id === ph.id))} />
            {ph.bodyArea && <span className="text-small font-medium leading-tight">{ph.bodyArea}</span>}
            {ph.caption && <span className="text-caption text-muted-foreground">{ph.caption}</span>}
            {ph.removed && <span className="text-caption text-muted-foreground">Removed: {ph.removed}</span>}
            <RecordFooter meta={ph.meta} remove={ph.remove ? { action: ph.remove, what: "photo" } : undefined} />
          </li>
        ))}
      </ul>

      {current && (
        <div role="dialog" aria-modal="true" aria-label={current.alt} className="fixed inset-0 z-50 flex flex-col bg-black/85 p-4" onClick={() => setOpen(null)}>
          <div className="flex items-center justify-between gap-2 text-white">
            <p className="min-w-0 truncate text-small">
              {[current.bodyArea, current.caption].filter(Boolean).join(": ") || current.alt}
              <span className="ml-2 text-white/60">
                {open! + 1} / {viewable.length}
              </span>
            </p>
            <Button type="button" variant="ghost" size="sm" className="text-white hover:bg-white/10" onClick={() => setOpen(null)} aria-label="Close" autoFocus>
              <X aria-hidden />
            </Button>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center" onClick={(e) => e.stopPropagation()}>
            {viewable.length > 1 && (
              <Button type="button" variant="ghost" className="absolute left-0 text-white hover:bg-white/10" onClick={() => step(-1)} aria-label="Previous photo">
                <ChevronLeft aria-hidden />
              </Button>
            )}
            <FullPhoto key={current.id} photo={current} />
            {viewable.length > 1 && (
              <Button type="button" variant="ghost" className="absolute right-0 text-white hover:bg-white/10" onClick={() => step(1)} aria-label="Next photo">
                <ChevronRight aria-hidden />
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
