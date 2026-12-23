// Auto SMS Conversations (protech-auto-sms `client/src/pages/conversations.tsx`), unchanged (read-only threads).
import { LoadError } from '@/components/load-error';
import { smsOutcome } from "@shared/autosms/delivery";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useRef, useState } from "react";
import {
  MessagesSquare,
  Phone,
  Send,
  ArrowDownLeft,
  User,
} from "lucide-react";
import { formatPhone } from "@shared/autosms/format";
import type { SmsMessage as Message } from "@shared/schema";
import { formatDateEST } from "./lib/format-date";

interface ConversationThread {
  phone: string;
  messages: Message[];
  lastMessage: Message;
  hasInbound: boolean;
}

export default function Conversations() {
  const previous = useRef<HTMLButtonElement | null>(null);
  const [selectedPhone, setSelectedPhone] = useState<string | null>(null);

  const { data: messages = [], isLoading, error, refetch } = useQuery<Message[]>({
    queryKey: ["/api/autosms/messages"],
  });

  const threads: ConversationThread[] = [];
  const phoneMap = new Map<string, Message[]>();

  for (const msg of messages) {
    const phone = msg.phone;
    if (!phoneMap.has(phone)) phoneMap.set(phone, []);
    phoneMap.get(phone)!.push(msg);
  }

  phoneMap.forEach((msgs, phone) => {
    const sorted = msgs.sort((a: Message, b: Message) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    threads.push({
      phone,
      messages: sorted,
      lastMessage: sorted[sorted.length - 1],
      hasInbound: sorted.some((m) => m.direction === "inbound"),
    });
  });

  threads.sort((a, b) => new Date(b.lastMessage.createdAt).getTime() - new Date(a.lastMessage.createdAt).getTime());

  const selectedThread = threads.find((t) => t.phone === selectedPhone);

  return (
    <div className="mx-auto max-w-6xl space-y-3 p-4 md:space-y-6 md:p-6">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight" data-testid="text-conversations-title">Conversations</h1>
        <p className="text-sm text-muted-foreground mt-1">SMS conversation threads per phone number</p>
      </div>

      {error ? <LoadError label="conversations" error={error} retry={() => void refetch()} /> : isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : threads.length === 0 ? (
        <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
          <div className="px-4 py-3 p-12 text-center">
            <MessagesSquare className="w-12 h-12 mx-auto text-muted-foreground/50 mb-3" />
            <p className="text-muted-foreground font-medium">No conversations yet</p>
            <p className="text-xs text-muted-foreground mt-1">Conversations appear when messages are sent and received</p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className={selectedThread ? "hidden lg:block" : "lg:col-span-1"}>
            <div className="divide-y divide-line overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
              {threads.map((thread) => (
                <button type="button" aria-pressed={selectedPhone === thread.phone}
                  key={thread.phone}
                  className={`w-full text-left cursor-pointer hover-elevate pt-3 ${selectedPhone === thread.phone ? "bg-brand-soft" : ""}`}
                  onClick={(e) => {
                    previous.current = e.currentTarget;
                    setSelectedPhone(thread.phone);
                    requestAnimationFrame(() => document.getElementById("back-to-conversations")?.focus());
                  }}
                  data-testid={`thread-${thread.phone}`}>
                  <div className="px-4 pb-3">
                    <div className="flex items-center gap-3">
                      <div className="p-2 rounded-md bg-muted">
                        <User className="w-4 h-4 text-muted-foreground" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-sm">{formatPhone(thread.phone)}</span>
                          {thread.hasInbound && (
                            <Badge variant="outline">Has Replies</Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground truncate mt-0.5">
                          {thread.lastMessage.body}
                        </p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {formatDateEST(thread.lastMessage.createdAt, "PP")}
                        </p>
                      </div>
                      <Badge variant="secondary">{thread.messages.length}</Badge>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className={selectedThread ? "min-w-0 lg:col-span-2" : "hidden lg:col-span-2 lg:block"}>
            {selectedThread && <button id="back-to-conversations" type="button" className="min-h-11 text-sm font-medium text-primary lg:hidden"
              onClick={() => {
                setSelectedPhone(null);
                requestAnimationFrame(() => previous.current?.focus());
              }}>← All conversations</button>}
            {selectedThread ? (
              <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
                <div className="p-4 border-b">
                  <div className="flex items-center gap-2">
                    <Phone className="w-4 h-4 text-muted-foreground" />
                    <span className="font-medium text-sm">{formatPhone(selectedThread.phone)}</span>
                    <Badge variant="outline">{selectedThread.messages.length} messages</Badge>
                  </div>
                </div>
                <div className="min-w-0 [overflow-wrap:anywhere] lg:h-[500px] lg:overflow-y-auto">
                  <div className="p-4 space-y-3">
                    {selectedThread.messages.map((msg) => (
                      <div
                        key={msg.id}
                        className={`flex ${msg.direction === "outbound" ? "justify-end" : "justify-start"}`}
                      >
                        <div
                          className={`max-w-[80%] rounded-md p-3 ${
                            msg.direction === "outbound"
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted"
                          }`}
                        >
                          <p className="text-sm whitespace-pre-wrap">{msg.body}</p>
                          <div className={`flex items-center gap-2 mt-1 text-xs ${
                            msg.direction === "outbound" ? "text-primary-foreground/70" : "text-muted-foreground"
                          }`}>
                            {msg.direction === "outbound" ? (
                              <Send className="w-3 h-3" />
                            ) : (
                              <ArrowDownLeft className="w-3 h-3" />
                            )}
                            <span>{formatDateEST(msg.createdAt, "PP p")}</span>
                            <span className="capitalize">{smsOutcome(msg) === "unknown" ? "Check delivery" : msg.status.replace(/_/g, " ")}</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
                <div className="px-4 py-3 p-12 text-center">
                  <MessagesSquare className="w-10 h-10 mx-auto text-muted-foreground/50 mb-3" />
                  <p className="text-muted-foreground">Select a conversation to view messages</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
