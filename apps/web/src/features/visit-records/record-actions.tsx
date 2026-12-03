"use client";

// The footer of a record (note, prescription, photo): who and when on the
// left, a ⋯ menu on the right with Edit and Remove. Rare, destructive actions
// sit behind the menu instead of a red button on every record. The chosen
// form opens below. The server checks every permission again.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/lib/action-result";
import { cn } from "@/lib/utils";
import { EntryEditForm, RemoveRecordForm, type TidyFn } from "./record-forms";

type Action = (state: ActionResult | null, form: FormData) => Promise<ActionResult>;

export function RecordFooter({
  meta,
  edit,
  remove,
}: {
  meta: React.ReactNode;
  /** Shown only to the author within the edit window. */
  edit?: { action: Action; body: string; followUpOn: string | null; isRecommendation: boolean; tidy?: TidyFn };
  remove?: { action: Action; what: string };
}) {
  const [menu, setMenu] = useState(false);
  const [mode, setMode] = useState<"edit" | "remove" | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const close = useCallback(() => setMode(null), []);

  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setMenu(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", esc);
    };
  }, [menu]);

  const choose = (m: "edit" | "remove") => {
    setMenu(false);
    setMode(m);
  };
  const hasActions = Boolean(edit || remove);

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 text-caption text-muted-foreground">{meta}</p>
        {hasActions && !mode && (
          <div ref={box} className="relative">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-muted-foreground"
              aria-label="More actions"
              aria-haspopup="menu"
              aria-expanded={menu}
              aria-controls={menuId}
              onClick={() => setMenu((m) => !m)}
            >
              <MoreHorizontal aria-hidden />
            </Button>
            {menu && (
              <div id={menuId} role="menu" className="absolute right-0 top-full z-20 mt-1 grid w-40 gap-0.5 rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg">
                {edit && (
                  <MenuItem onClick={() => choose("edit")}>
                    <Pencil aria-hidden /> Edit
                  </MenuItem>
                )}
                {remove && (
                  <MenuItem onClick={() => choose("remove")} danger>
                    <Trash2 aria-hidden /> Remove…
                  </MenuItem>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      {mode === "edit" && edit && <EntryEditForm {...edit} onClose={close} />}
      {mode === "remove" && remove && <RemoveRecordForm action={remove.action} what={remove.what} onClose={close} />}
    </>
  );
}

function MenuItem({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-small hover:bg-muted focus-visible:bg-muted focus-visible:outline-none [&_svg]:size-4",
        danger && "text-destructive",
      )}
    >
      {children}
    </button>
  );
}
