"use client";

import { useState } from "react";
import { Undo2 } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { RecordDraft } from "@/hooks/use-record-draft";

/**
 * Inline status for a form section with unsaved edits (hooks/use-record-draft.ts): says the edits are
 * not saved yet (and whether they were restored from an earlier visit), and offers "Discard changes"
 * — confirmed first — which reverts the section to the latest saved data. Renders nothing when clean.
 */
export function DraftNotice({ draft }: { draft: RecordDraft }) {
  const [confirming, setConfirming] = useState(false);
  if (!draft.dirty) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="draft-notice" role="status">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
        <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
        {draft.restored ? "Unsaved changes restored" : "Unsaved changes"}
      </span>
      {draft.serverChanged && (
        <span className="text-amber-700 dark:text-amber-300" data-testid="draft-server-changed">
          The saved record changed since these edits began — check before saving.
        </span>
      )}
      {draft.storageFailed && (
        <span className="text-destructive">The browser could not keep a copy of these edits — save before leaving this screen.</span>
      )}
      <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => setConfirming(true)} data-testid="draft-discard">
        <Undo2 className="mr-1 h-3.5 w-3.5" />
        Discard changes
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-testid="draft-discard-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your unsaved edits in this section will be removed and the last saved data shown again. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                draft.discard();
                setConfirming(false);
              }}
            >
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
