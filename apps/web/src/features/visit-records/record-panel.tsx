"use client";

// A record section (Prescriptions, Photos) whose "Add" form stays closed
// until staff ask for it, so the page shows records first, not empty forms.
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";

export function RecordPanel({
  title,
  count,
  icon,
  addLabel,
  form,
  children,
}: {
  title: string;
  count: number;
  icon: React.ReactNode;
  /** Absent: the person may not add here (the form is not rendered at all). */
  addLabel?: string;
  form?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4 rounded-xl border bg-card p-5 shadow-card">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-body font-semibold">
          <span className="text-primary [&_svg]:size-4">{icon}</span>
          {title}
          <span className="rounded-full bg-muted px-2 py-0.5 text-caption font-medium text-muted-foreground">{count}</span>
        </h3>
        {addLabel && form && (
          <Button type="button" variant={open ? "ghost" : "outline"} size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? <X aria-hidden /> : <Plus aria-hidden />} {open ? "Close" : addLabel}
          </Button>
        )}
      </div>
      {open && form && <div className="rounded-lg border bg-muted/30 p-4">{form}</div>}
      {children}
    </section>
  );
}
