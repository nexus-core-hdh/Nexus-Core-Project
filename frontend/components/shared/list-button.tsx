"use client";

import { List } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/lib/app-navigation";
import { openListTab } from "@/lib/workspace/navigate";
import { cn } from "@/lib/utils";

/**
 * The standard "List" toolbar button of a card / entry screen (placed before "New"). Opens or
 * re-activates the screen's existing list tab — see openListTab: an already-open list for the same
 * context keeps its search / filters / sorting / paging. Navigation only: it never saves, creates,
 * approves or changes the record. `className` only matches the height/text size of the toolbar's
 * neighbouring buttons; icon, label, variant and placement are the same everywhere.
 */
export function ListButton({ href, className }: { href: string; className?: string }) {
  const router = useRouter();
  return (
    <Button type="button" variant="outline" size="sm" className={cn(className)} onClick={() => openListTab(router, href)}
      data-testid="list-button" title="Open the list">
      <List className="mr-1.5 h-3.5 w-3.5" />List
    </Button>
  );
}
