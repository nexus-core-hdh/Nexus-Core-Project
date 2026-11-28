"use client";

// AI Chat V2 sidebar: the user's REAL conversations, saved in this browser only (lib/ai-assistant/
// conversations.ts — no server storage exists for AI chats). Search filters them by title; each item
// opens that conversation; Rename and Delete act on exactly that conversation; New Chat starts a
// separate one. The template's sample chats and its non-functional controls (Share, Pin, Explore,
// Library, History, Upgrade) are gone.
import React, { useMemo, useState, useSyncExternalStore } from "react";
import Link from "@/components/app-link";
import { cn } from "@/lib/utils";
import { useParams } from "next/navigation";
import { useRouter } from "@/lib/app-navigation";
import { Ellipsis, Menu, Plus, Search } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog";
import { type Conversation, conversationStore, groupByDate, MAX_CONVERSATIONS } from "@/lib/ai-assistant/conversations";

const CHAT_PATH = "/apps/ai-chat-v2";

const SidebarContent = () => {
  const store = useSyncExternalStore(conversationStore.subscribe, conversationStore.getSnapshot, conversationStore.getServerSnapshot);
  const [searchQuery, setSearchQuery] = useState("");
  const [renaming, setRenaming] = useState<Conversation | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleting, setDeleting] = useState<Conversation | null>(null);
  const params = useParams<{ id?: string }>();
  const router = useRouter();
  const activeId = params?.id ?? store.activeId;

  const groups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return groupByDate(q ? store.conversations.filter((c) => c.title.toLowerCase().includes(q)) : store.conversations);
  }, [store.conversations, searchQuery]);

  const startRename = (c: Conversation) => {
    setRenameValue(c.title);
    setRenaming(c);
  };
  const confirmRename = () => {
    if (!renaming) return;
    if (conversationStore.rename(renaming.id, renameValue)) toast.success("Conversation renamed");
    else toast.error("Could not rename — the title cannot be empty.");
    setRenaming(null);
  };
  const confirmDelete = () => {
    if (!deleting) return;
    const wasActive = deleting.id === activeId;
    if (conversationStore.remove(deleting.id)) {
      toast.success("Conversation deleted");
      if (wasActive) {
        conversationStore.requestNewChat();
        if (params?.id) router.push(CHAT_PATH);
      }
    } else toast.error("Could not delete — the conversation no longer exists.");
    setDeleting(null);
  };

  return (
    <div className="flex h-full flex-col border-e lg:w-72">
      <div className="border-b px-4 py-2">
        <div className="relative">
          <Search className="text-muted-foreground absolute top-1/2 left-0 h-4 w-4 -translate-y-1/2 transform" />
          <Input
            placeholder="Search chats..."
            aria-label="Search chats"
            className="bg-background border-transparent pl-6 text-sm shadow-none focus:border-transparent! focus:shadow-none focus:ring-0!"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <p className="text-muted-foreground mt-1 text-[11px]" data-testid="history-storage-note">
          {store.userId ? "Saved in this browser only." : "Sign in to save conversations."}
        </p>
        {store.saveError ? (
          <p role="alert" className="text-destructive mt-1 text-[11px]">
            {store.saveError}
          </p>
        ) : null}
        {store.dropped > 0 ? (
          <p className="text-muted-foreground mt-1 text-[11px]">Older conversations were removed (limit {MAX_CONVERSATIONS}).</p>
        ) : null}
      </div>

      <nav className="grow space-y-4 overflow-y-auto p-4 lg:space-y-8" aria-label="Conversations">
        {groups.map((group) => (
          <div key={group.key}>
            <h3 className="text-muted-foreground mb-4 text-xs">{group.title}</h3>
            <div className="space-y-0.5">
              {group.items.map((conversation) => (
                <div className="group flex items-center" key={conversation.id} data-conversation-id={conversation.id}>
                  <Link
                    href={`${CHAT_PATH}/${conversation.id}`}
                    title={conversation.title}
                    className={cn(
                      "hover:bg-muted block w-full min-w-0 justify-start truncate rounded-lg p-2 px-3 text-start text-sm",
                      activeId === conversation.id && "bg-muted"
                    )}>
                    {conversation.title}
                  </Link>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" aria-label={`Actions for ${conversation.title}`} className="group-hover:opacity-100 md:opacity-0">
                        <Ellipsis />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem onSelect={() => startRename(conversation)}>Rename</DropdownMenuItem>
                      <DropdownMenuItem className="text-red-500!" onSelect={() => setDeleting(conversation)}>
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              ))}
            </div>
          </div>
        ))}
        {!store.conversations.length && (
          <div className="text-muted-foreground py-4 text-center text-sm">No conversations yet.</div>
        )}
        {store.conversations.length > 0 && !groups.length && searchQuery && (
          <div className="text-muted-foreground py-4 text-center text-sm">No conversations found</div>
        )}
      </nav>

      <div className="border-t p-4">
        <Button className="w-full" asChild>
          <Link href={CHAT_PATH} onClick={() => conversationStore.requestNewChat()}>
            <Plus />
            New Chat
          </Link>
        </Button>
      </div>

      <Dialog open={!!renaming} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename conversation</DialogTitle>
            <DialogDescription>The new title is saved in this browser.</DialogDescription>
          </DialogHeader>
          <Input
            aria-label="Conversation title"
            value={renameValue}
            maxLength={200}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && confirmRename()}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenaming(null)}>
              Cancel
            </Button>
            <Button onClick={confirmRename} disabled={!renameValue.trim()}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete conversation?</AlertDialogTitle>
            <AlertDialogDescription>
              “{deleting?.title}” will be removed from this browser. Its documents stay in your files.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={confirmDelete}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default function AIChatSidebar() {
  return (
    <>
      {/* Desktop Sidebar */}
      <div className="hidden md:flex">
        <SidebarContent />
      </div>

      {/* Mobile Sidebar */}
      <Sheet>
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon" className="absolute end-0 top-0 z-10 md:hidden">
            <Menu />
          </Button>
        </SheetTrigger>
        <SheetContent side="left">
          <SidebarContent />
        </SheetContent>
      </Sheet>
    </>
  );
}
