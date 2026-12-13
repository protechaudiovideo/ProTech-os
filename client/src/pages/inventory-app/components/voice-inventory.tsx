import { useState, useEffect, useRef, useCallback } from "react";
import { useLocation } from "wouter";
import { Mic, MicOff, Loader2, Check, X, AlertCircle, ChevronDown, ChevronUp, Edit2, Plus, Minus, ArrowLeft, ExternalLink, Trash2, AlertTriangle, Hand, PointerIcon } from "lucide-react";
import { Button } from "@/pages/inventory-app/components/ui/button";
import { Badge } from "@/pages/inventory-app/components/ui/badge";
import { Input } from "@/pages/inventory-app/components/ui/input";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/pages/inventory-app/components/ui/collapsible";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/pages/inventory-app/components/ui/select";
import { Switch } from "@/pages/inventory-app/components/ui/switch";
import { Label } from "@/pages/inventory-app/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/pages/inventory-app/components/ui/sheet";
import { useAudioRecorder, type RecordingState } from "@/pages/inventory-app/hooks/use-audio-recorder";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient, inventoryFetch } from "@/pages/inventory-app/lib/queryClient";
import { useToast } from "@/pages/inventory-app/hooks/use-toast";
import type { VoiceParseResponse, VoiceConfirmResponse, VoiceTranscribeResponse, VoiceDeleteResponse, ParsedVoiceCommand, Location } from "@shared/schema/inventory";
import { useAddItem } from "@/pages/inventory-app/lib/add-item-context";

interface VoiceInventoryProps {
  onComplete?: () => void;
  /** When true, component is controlled externally and won't render its own button */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

type VoiceFlowState = 
  | "idle"
  | "ready"
  | "recording"
  | "transcribing"
  | "processing"
  | "selecting_item"
  | "confirming"
  | "confirm_create"
  | "confirm_delete"
  | "success"
  | "error";

// Check if Web Speech API is available for fallback
const hasWebSpeechAPI = typeof window !== "undefined" && 
  ("webkitSpeechRecognition" in window || "SpeechRecognition" in window);

export function VoiceInventory({ onComplete, open: controlledOpen, onOpenChange }: VoiceInventoryProps) {
  const [, navigate] = useLocation();
  const [flowState, setFlowState] = useState<VoiceFlowState>("idle");
  const [internalOpen, setInternalOpen] = useState(false);
  
  // Support both controlled and uncontrolled modes
  const isControlled = controlledOpen !== undefined;
  const sheetOpen = isControlled ? controlledOpen : internalOpen;
  const setSheetOpen = (open: boolean) => {
    if (isControlled && onOpenChange) {
      onOpenChange(open);
    } else {
      setInternalOpen(open);
    }
  };
  const [parseResult, setParseResult] = useState<VoiceParseResponse | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [originalTranscript, setOriginalTranscript] = useState<string>("");
  const [normalizedTranscript, setNormalizedTranscript] = useState<string>("");
  const [usingBrowserSpeech, setUsingBrowserSpeech] = useState(false);
  const [shouldTryFallback, setShouldTryFallback] = useState(false);
  const [debugInfo, setDebugInfo] = useState<Record<string, any> | null>(null);
  const [lastBlobInfo, setLastBlobInfo] = useState<{ type: string; size: number } | null>(null);
  const [isEditingTranscript, setIsEditingTranscript] = useState(false);
  const [editedTranscript, setEditedTranscript] = useState("");
  const [showDebug, setShowDebug] = useState(false);
  
  // Editable command state for confirmation screen
  const [editAction, setEditAction] = useState<"add" | "remove" | "set" | "status">("add");
  const [editQuantity, setEditQuantity] = useState<number>(1);
  const [editStatusChange, setEditStatusChange] = useState<"filled" | "good" | "mid" | "low" | "empty" | "ordered">("good");
  
  // Delete item state
  const [deleteItemId, setDeleteItemId] = useState<string | null>(null);
  
  // Recording mode: "hold" (hold to talk) or "tap" (tap to start/stop)
  const [recordingMode, setRecordingMode] = useState<"hold" | "tap">(() => {
    if (typeof window !== "undefined") {
      return (localStorage.getItem("voiceRecordingMode") as "hold" | "tap") || "hold";
    }
    return "hold";
  });
  
  // Track successful confirmation for button animation
  const [confirmSuccess, setConfirmSuccess] = useState(false);
  
  const { toast } = useToast();
  const { openAddItem } = useAddItem();
  const isRecordingRef = useRef(false);
  
  // Check for debug mode via URL param
  const isDebugMode = import.meta.env.DEV || 
    (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("debugVoice"));

  // Fetch locations for create form
  const { data: locations = [] } = useQuery<Location[]>({
    queryKey: ["/api/locations"],
  });

  const {
    state: recordingState,
    error: recordingError,
    isSupported,
    recordingDuration,
    permissionState,
    requestPermission,
    startRecording,
    stopRecording,
    cancelRecording,
  } = useAudioRecorder();
  
  // Request microphone permission when sheet opens (in openVoiceSheet function)
  // This ensures the permission popup appears before the user tries to hold-to-record

  const transcribeMutation = useMutation({
    mutationFn: async (audioBlob: Blob) => {
      // Store blob info for diagnostics
      setLastBlobInfo({ type: audioBlob.type, size: audioBlob.size });
      
      let extension = "webm";
      const blobType = audioBlob.type.toLowerCase();
      if (blobType.includes("mp4") || blobType.includes("m4a") || blobType.includes("x-m4a")) {
        extension = "m4a";
      } else if (blobType.includes("ogg")) {
        extension = "ogg";
      } else if (blobType.includes("wav") || blobType.includes("wave")) {
        extension = "wav";
      }
      
      const filename = `voice-input.${extension}`;
      
      if (isDebugMode) {
        console.log("[VoiceInventory] Uploading audio:", {
          type: audioBlob.type,
          size: audioBlob.size,
          filename,
        });
      }
      
      const formData = new FormData();
      formData.append("audio", audioBlob, filename);
      
      const res = await inventoryFetch("/api/voice/transcribe", {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      
      const responseData = await res.json();
      
      // Store debug info regardless of success/failure
      if (responseData.debug) {
        setDebugInfo(responseData.debug);
      }
      
      if (!res.ok) {
        throw new Error(responseData.message || responseData.error || "Transcription failed");
      }
      
      return responseData as VoiceTranscribeResponse;
    },
    onSuccess: (data) => {
      setOriginalTranscript(data.transcript);
      setNormalizedTranscript(data.normalizedTranscript);
      setEditedTranscript(data.transcript);
      
      // Store debug info
      if (data.debug) {
        setDebugInfo(data.debug);
      }
      
      // Check for server-provided error codes first
      if (data.errorCode) {
        setFlowState("error");
        switch (data.errorCode) {
          case "EMPTY_TRANSCRIPT":
            setErrorMessage("Couldn't hear that clearly. Try speaking closer to the mic.");
            break;
          case "FILE_TOO_SMALL":
            setErrorMessage("Recording was too short. Try speaking a bit longer.");
            break;
          case "FORMAT_ERROR":
            setErrorMessage("Audio format issue. Try recording again.");
            break;
          case "TRANSCRIPTION_FAILED":
            setErrorMessage("Transcription failed. Please try again.");
            break;
          default:
            setErrorMessage("Something went wrong. Please try again.");
        }
        return;
      }
      
      // Only proceed if we have ANY meaningful transcript
      const hasTranscript = data.transcript && data.transcript.trim().length > 0;
      
      if (hasTranscript) {
        setFlowState("processing");
        parseMutation.mutate(data.normalizedTranscript || data.transcript);
      } else {
        // Empty transcript with no error code - try fallback if available
        if (hasWebSpeechAPI) {
          console.log("[VoiceInventory] No transcript received, attempting Web Speech API fallback");
          setShouldTryFallback(true);
        } else {
          setFlowState("error");
          setErrorMessage("Couldn't hear that clearly. Try speaking closer to the mic.");
        }
      }
    },
    onError: (error: Error) => {
      console.error("[VoiceInventory] Transcription error:", error);
      
      // Try Web Speech API as automatic fallback
      if (hasWebSpeechAPI) {
        console.log("[VoiceInventory] Attempting Web Speech API fallback");
        setShouldTryFallback(true);
      } else {
        setFlowState("error");
        setErrorMessage(error.message || "Transcription failed. Try using Chrome or Edge for better voice support.");
      }
    },
  });

  const parseMutation = useMutation({
    mutationFn: async (transcript: string) => {
      const res = await apiRequest("POST", "/api/voice/parse", { transcript });
      return res.json() as Promise<VoiceParseResponse>;
    },
    onSuccess: (data) => {
      setParseResult(data);
      
      // Handle item_create action
      if (data.command.action === "item_create") {
        // Close voice modal and open AddItemModal with pre-filled values
        setSheetOpen(false);
        resetFlow();
        
        // Try to find location matching parsed location hint
        let locationId = "";
        if (data.command.location !== "unknown" && locations.length > 0) {
          const matchingLoc = locations.find(l => l.type === data.command.location);
          if (matchingLoc) {
            locationId = matchingLoc.id;
          }
        } else if (locations.length > 0) {
          locationId = locations[0].id;
        }
        
        // Open AddItemModal with voice data pre-filled
        openAddItem({
          name: data.command.rawItemText || "",
          category: data.command.category || "equipment",
          quantity: data.command.quantity || 0,
          locationId,
          fromVoice: true,
        });
        
        toast({
          title: "Opening item form",
          description: `Creating new item "${data.command.rawItemText || ""}"`,
        });
        return;
      }
      
      // Handle item_delete action
      if (data.command.action === "item_delete") {
        if (data.matchCandidates.length === 1) {
          setDeleteItemId(data.matchCandidates[0].id);
          setSelectedItemId(data.matchCandidates[0].id);
          setFlowState("confirm_delete");
        } else if (data.matchCandidates.length > 0) {
          setFlowState("selecting_item");
        } else {
          setFlowState("error");
          setErrorMessage("Couldn't find the item you want to delete. Try saying the name more clearly.");
        }
        return;
      }
      
      // Regular quantity/status actions
      if (data.matchCandidates.length === 1 && !data.command.needsClarification) {
        setSelectedItemId(data.matchCandidates[0].id);
        setFlowState("confirming");
      } else if (data.matchCandidates.length > 0) {
        setFlowState("selecting_item");
      } else {
        setFlowState("error");
        setErrorMessage("No matching items found. Try saying the item name more clearly.");
      }
    },
    onError: (error: Error) => {
      setFlowState("error");
      setErrorMessage(error.message || "Failed to parse voice command");
    },
  });

  const confirmMutation = useMutation({
    mutationFn: async (params: { command: ParsedVoiceCommand; chosenItemId: string; transcript: string }) => {
      const res = await apiRequest("POST", "/api/voice/confirm", params);
      return res.json() as Promise<VoiceConfirmResponse>;
    },
    onSuccess: () => {
      // Show success animation on button (green checkmark)
      setConfirmSuccess(true);
      
      // Invalidate all relevant queries to update dashboard, low stock, and other areas
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      queryClient.invalidateQueries({ queryKey: ["/api/folders"] });
      queryClient.invalidateQueries({ queryKey: ["/api/folders/all"] });
      queryClient.invalidateQueries({ queryKey: ["/api/locations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      queryClient.invalidateQueries({ queryKey: ["/api/audit-log"] });
      
      // After 1 second pause showing the checkmark, close the sheet
      setTimeout(() => {
        handleCancel();
        onComplete?.();
      }, 1000);
    },
    onError: (error: Error) => {
      setFlowState("error");
      setErrorMessage(error.message || "Failed to update inventory");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (params: { itemId: string; transcript: string }) => {
      const res = await apiRequest("POST", "/api/voice/delete", params);
      return res.json() as Promise<VoiceDeleteResponse>;
    },
    onSuccess: (data) => {
      setConfirmSuccess(true);
      
      // Invalidate all relevant queries - use predicate to match all /api/items queries regardless of params
      queryClient.invalidateQueries({ 
        predicate: (query) => {
          const key = query.queryKey;
          return Array.isArray(key) && typeof key[0] === 'string' && key[0].startsWith('/api/items');
        }
      });
      queryClient.invalidateQueries({ queryKey: ["/api/folders"] });
      queryClient.invalidateQueries({ queryKey: ["/api/folders/all"] });
      queryClient.invalidateQueries({ queryKey: ["/api/locations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      queryClient.invalidateQueries({ queryKey: ["/api/audit-log"] });
      
      toast({
        title: "Item Deleted",
        description: `${data.deletedItem.name} has been removed from inventory`,
        variant: "destructive",
      });
      
      setTimeout(() => {
        handleCancel();
        onComplete?.();
      }, 1000);
    },
    onError: (error: Error) => {
      setFlowState("error");
      setErrorMessage(error.message || "Failed to delete item");
    },
  });

  useEffect(() => {
    if (recordingState === "recording") {
      setFlowState("recording");
      isRecordingRef.current = true;
    } else if (recordingState === "error" && recordingError) {
      setFlowState("error");
      setErrorMessage(recordingError);
      isRecordingRef.current = false;
    }
  }, [recordingState, recordingError]);

  // Handle Web Speech API fallback trigger
  useEffect(() => {
    if (!shouldTryFallback) return;
    
    setShouldTryFallback(false);
    setFlowState("transcribing");
    setUsingBrowserSpeech(true);
    
    // Execute Web Speech API fallback
    const runFallback = async () => {
      const transcript = await tryWebSpeechFallback();
      if (transcript && transcript.trim()) {
        setOriginalTranscript(transcript);
        setNormalizedTranscript(transcript);
        setFlowState("processing");
        parseMutation.mutate(transcript);
      } else {
        setFlowState("error");
        setErrorMessage("Couldn't hear that clearly. Try speaking closer to the mic.");
      }
    };
    
    runFallback();
  }, [shouldTryFallback]);

  // Web Speech API fallback for transcription
  async function tryWebSpeechFallback(): Promise<string | null> {
    if (!hasWebSpeechAPI) return null;
    
    return new Promise((resolve) => {
      const SpeechRecognition = (window as any).webkitSpeechRecognition || (window as any).SpeechRecognition;
      const recognition = new SpeechRecognition();
      
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.lang = "en-US";
      recognition.maxAlternatives = 1;
      
      let resolved = false;
      
      recognition.onresult = (event: any) => {
        if (resolved) return;
        resolved = true;
        const transcript = event.results[0]?.[0]?.transcript || "";
        resolve(transcript);
      };
      
      recognition.onerror = () => {
        if (resolved) return;
        resolved = true;
        resolve(null);
      };
      
      recognition.onend = () => {
        if (resolved) return;
        resolved = true;
        resolve(null);
      };
      
      // Set timeout for speech recognition
      setTimeout(() => {
        if (!resolved) {
          resolved = true;
          recognition.stop();
          resolve(null);
        }
      }, 10000);
      
      recognition.start();
    });
  }

  function resetFlow() {
    setFlowState("idle");
    setParseResult(null);
    setSelectedItemId(null);
    setErrorMessage(null);
    setOriginalTranscript("");
    setNormalizedTranscript("");
    setUsingBrowserSpeech(false);
    setShouldTryFallback(false);
    setDebugInfo(null);
    setLastBlobInfo(null);
    setIsEditingTranscript(false);
    setEditedTranscript("");
    setConfirmSuccess(false);
    // Reset delete state
    setDeleteItemId(null);
    cancelRecording();
    isRecordingRef.current = false;
  }

  function handleEditTranscript() {
    setIsEditingTranscript(true);
    setEditedTranscript(originalTranscript);
  }

  async function handleSubmitEditedTranscript() {
    if (!editedTranscript.trim()) return;
    setIsEditingTranscript(false);
    setOriginalTranscript(editedTranscript);
    setFlowState("processing");
    
    // Send edited transcript to server for normalization and parsing
    try {
      const res = await inventoryFetch("/api/voice/normalize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcript: editedTranscript }),
        credentials: "include",
      });
      if (res.ok) {
        const data = await res.json();
        setNormalizedTranscript(data.normalizedTranscript);
        parseMutation.mutate(data.normalizedTranscript);
      } else {
        // If normalization fails, use the raw transcript
        setNormalizedTranscript(editedTranscript);
        parseMutation.mutate(editedTranscript);
      }
    } catch {
      // If normalization fails, use the raw transcript
      setNormalizedTranscript(editedTranscript);
      parseMutation.mutate(editedTranscript);
    }
  }

  // Track if we're holding the record button
  const isHoldingRef = useRef(false);
  
  // Handle controlled mode: when sheet opens externally, setup flow and request permission
  useEffect(() => {
    if (isControlled && controlledOpen && flowState === "idle") {
      resetFlow();
      setFlowState("ready");
      if (permissionState !== "granted") {
        requestPermission();
      }
    }
  }, [isControlled, controlledOpen, flowState, permissionState, requestPermission]);
  
  // Open the voice sheet (header button - only used in uncontrolled mode)
  async function openVoiceSheet() {
    resetFlow();
    setFlowState("ready");
    setSheetOpen(true);
    
    // Request microphone permission immediately when opening sheet
    // This shows the permission popup before the user tries to hold-to-record
    if (permissionState !== "granted") {
      await requestPermission();
    }
  }
  
  // Begin recording when user presses hold-to-speak button
  async function beginHoldRecording() {
    if (isHoldingRef.current) return;
    isHoldingRef.current = true;
    setFlowState("recording");
    
    // Attach release listeners immediately
    const handleRelease = async () => {
      if (!isHoldingRef.current) return;
      isHoldingRef.current = false;
      
      // Remove listeners
      document.removeEventListener("pointerup", handleRelease);
      document.removeEventListener("touchend", handleRelease);
      document.removeEventListener("pointercancel", handleRelease);
      
      // Stop recording and process
      endHoldRecording();
    };
    
    document.addEventListener("pointerup", handleRelease);
    document.addEventListener("touchend", handleRelease);
    document.addEventListener("pointercancel", handleRelease);
    
    await startRecording();
  }
  
  // End recording when user releases hold-to-speak button
  async function endHoldRecording() {
    if (!isRecordingRef.current) return;
    isRecordingRef.current = false;
    isHoldingRef.current = false;
    
    setFlowState("transcribing");
    const audioBlob = await stopRecording();
    
    if (audioBlob && audioBlob.size > 0) {
      transcribeMutation.mutate(audioBlob);
    } else {
      setFlowState("error");
      setErrorMessage("No audio recorded. Please try again.");
    }
  }

  async function handleStopRecording() {
    endHoldRecording();
  }

  // Tap-to-talk: toggle recording on/off
  async function handleTapToggle() {
    if (isRecordingRef.current) {
      // Stop recording
      endHoldRecording();
    } else {
      // Start recording
      isRecordingRef.current = true;
      setFlowState("recording");
      await startRecording();
    }
  }

  function handleRecordingModeChange(checked: boolean) {
    const mode = checked ? "tap" : "hold";
    setRecordingMode(mode);
    localStorage.setItem("voiceRecordingMode", mode);
  }

  function handleItemSelect(itemId: string) {
    setSelectedItemId(itemId);
    
    // Find the selected item to check its category
    const item = parseResult?.matchCandidates.find(c => c.id === itemId);
    const isStatusBasedSundry = item?.category === "consumable" && item?.sundryTrackingMode !== "quantity";
    
    // Check if this is a delete action
    if (parseResult?.command?.action === "item_delete") {
      setDeleteItemId(itemId);
      setFlowState("confirm_delete");
      return;
    }
    
    // Initialize edit state based on item category and parsed command
    if (parseResult?.command) {
      if (isStatusBasedSundry) {
        setEditAction("status");
        setEditStatusChange(item?.consumableStatus || parseResult.command.statusChange || "good");
      } else {
        // Preserve the parsed action (add/remove/set)
        const parsedAction = parseResult.command.action;
        if (parsedAction === "add" || parsedAction === "remove" || parsedAction === "set") {
          setEditAction(parsedAction);
        } else {
          setEditAction("add");
        }
        setEditQuantity(parseResult.command.quantity ?? 1);
      }
    }
    setFlowState("confirming");
  }

  function handleDeleteConfirm() {
    if (!deleteItemId) return;
    
    deleteMutation.mutate({
      itemId: deleteItemId,
      transcript: normalizedTranscript || originalTranscript,
    });
  }

  function handleConfirm() {
    if (!parseResult || !selectedItemId) return;
    
    // Use edited values instead of original parsed command
    const editedCommand: ParsedVoiceCommand = {
      ...parseResult.command,
      action: editAction,
      quantity: editAction === "status" ? null : editQuantity,
      statusChange: editAction === "status" ? editStatusChange : null,
    };
    
    confirmMutation.mutate({
      command: editedCommand,
      chosenItemId: selectedItemId,
      transcript: normalizedTranscript || originalTranscript,
    });
  }

  function handleCancel() {
    resetFlow();
    setSheetOpen(false);
  }

  function handleRetry() {
    resetFlow();
    setFlowState("ready");
  }

  const getActionLabel = (action: string, statusChange?: string | null) => {
    switch (action) {
      case "add": return "Add";
      case "remove": return "Remove";
      case "set": return "Set to";
      case "status": return `Mark as ${statusChange || ""}`;
      default: return action;
    }
  };

  const getActionBadgeVariant = (action: string): "default" | "secondary" | "destructive" | "outline" => {
    switch (action) {
      case "add": return "default";
      case "remove": return "destructive";
      case "set": return "secondary";
      case "status": return "outline";
      default: return "outline";
    }
  };

  const getStatusLabel = (status: string) => {
    return status.charAt(0).toUpperCase() + status.slice(1);
  };

  const selectedItem = parseResult?.matchCandidates.find(c => c.id === selectedItemId);
  const command = parseResult?.command;

  return (
    <>
      {/* Only render button in uncontrolled mode */}
      {!isControlled && (
        <Button
          variant="ghost"
          size="icon"
          onClick={openVoiceSheet}
          disabled={!isSupported}
          data-testid="button-voice-inventory"
          title={isSupported ? "Voice Inventory" : "Audio recording not supported"}
        >
          <Mic className="h-5 w-5" />
        </Button>
      )}

      <Sheet open={sheetOpen} onOpenChange={(open) => {
        if (!open) handleCancel();
        else setSheetOpen(open);
      }}>
        <SheetContent side="bottom" className="h-auto max-h-[80dvh]">
          <SheetHeader>
            <SheetTitle>Voice Inventory</SheetTitle>
            <SheetDescription>
              Update inventory using voice commands
            </SheetDescription>
          </SheetHeader>

          <div className="py-6 space-y-6">
            {(flowState === "ready" || flowState === "recording") && (
              <div className="flex flex-col items-center" style={{ minHeight: "200px" }}>
                <p className="text-sm text-muted-foreground text-center h-5 mb-6">
                  {flowState === "recording" 
                    ? "\u00A0" 
                    : recordingMode === "hold" 
                      ? "Hold the button and speak your command"
                      : "Tap to start recording, tap again to stop"}
                </p>
                {recordingMode === "hold" ? (
                  <button
                    onPointerDown={(e) => {
                      e.preventDefault();
                      if (flowState === "ready") {
                        beginHoldRecording();
                      }
                    }}
                    onContextMenu={(e) => e.preventDefault()}
                    className={`w-24 h-24 rounded-full flex items-center justify-center touch-none select-none transition-transform active:scale-95 ${
                      flowState === "recording" 
                        ? "bg-destructive animate-pulse" 
                        : "bg-primary"
                    }`}
                    data-testid="button-hold-to-speak"
                  >
                    <Mic className={`w-12 h-12 ${
                      flowState === "recording" 
                        ? "text-destructive-foreground" 
                        : "text-primary-foreground"
                    }`} />
                  </button>
                ) : (
                  <button
                    onClick={(e) => {
                      e.preventDefault();
                      handleTapToggle();
                    }}
                    className={`w-24 h-24 rounded-full flex items-center justify-center touch-none select-none transition-transform active:scale-95 ${
                      flowState === "recording" 
                        ? "bg-destructive animate-pulse" 
                        : "bg-primary"
                    }`}
                    data-testid="button-tap-to-speak"
                  >
                    <Mic className={`w-12 h-12 ${
                      flowState === "recording" 
                        ? "text-destructive-foreground" 
                        : "text-primary-foreground"
                    }`} />
                  </button>
                )}
                <div className="mt-6 text-center h-12">
                  {flowState === "recording" ? (
                    <>
                      <p className="text-lg font-medium">Listening...</p>
                      <p className="text-sm text-muted-foreground">
                        {recordingMode === "hold" ? "Release to process your command" : "Tap the button again to stop"}
                      </p>
                    </>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Try: "Added 5 HDMI cables", "Removed 2 LV1s", "Delete the old speaker wire", or "Mark staples as low"
                    </p>
                  )}
                </div>
              </div>
            )}

            {flowState === "transcribing" && (
              <div className="flex flex-col items-center gap-4">
                <Loader2 className="w-12 h-12 animate-spin text-primary" />
                <p className="text-lg">Transcribing audio...</p>
              </div>
            )}

            {flowState === "processing" && (
              <div className="flex flex-col items-center gap-4">
                <Loader2 className="w-12 h-12 animate-spin text-primary" />
                <div className="space-y-1 text-center">
                  <p className="text-lg">Processing command...</p>
                  {originalTranscript && (
                    <p className="text-sm text-muted-foreground">"{originalTranscript}"</p>
                  )}
                  {normalizedTranscript && normalizedTranscript !== originalTranscript && (
                    <p className="text-xs text-muted-foreground">
                      Normalized: "{normalizedTranscript}"
                    </p>
                  )}
                </div>
              </div>
            )}

            {flowState === "selecting_item" && parseResult && (
              <div className="space-y-4">
                <div className="space-y-2">
                  {originalTranscript && (
                    <p className="text-sm text-muted-foreground">
                      Heard: "{originalTranscript}"
                    </p>
                  )}
                  {normalizedTranscript && normalizedTranscript !== originalTranscript && (
                    <p className="text-xs text-muted-foreground">
                      Normalized: "{normalizedTranscript}"
                    </p>
                  )}
                </div>
                
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge variant={getActionBadgeVariant(command?.action || "")}>
                    {command?.action === "status" 
                      ? getActionLabel(command.action, command.statusChange)
                      : `${getActionLabel(command?.action || "")} ${command?.quantity ?? ""}`}
                  </Badge>
                  <span className="text-muted-foreground">
                    "{command?.rawItemText}"
                  </span>
                </div>
                
                <p className="text-sm text-muted-foreground">
                  Select the matching item:
                </p>
                
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {parseResult.matchCandidates.map((item) => (
                    <button
                      key={item.id}
                      onClick={() => handleItemSelect(item.id)}
                      className="w-full p-3 text-left rounded-md border hover-elevate active-elevate-2 flex items-center justify-between gap-2"
                      data-testid={`button-select-item-${item.id}`}
                    >
                      <div className="flex-1 min-w-0">
                        <p className="font-medium truncate">{item.label}</p>
                        <p className="text-sm text-muted-foreground truncate">
                          {item.locationName} / {item.folderName}
                        </p>
                      </div>
                      <Badge variant="outline" className="shrink-0">
                        {item.category === "consumable" && item.sundryTrackingMode !== "quantity"
                          ? getStatusLabel(item.consumableStatus || "good")
                          : `Qty: ${item.quantity}`}
                      </Badge>
                    </button>
                  ))}
                </div>
                
                <div className="flex gap-2 pt-2">
                  <Button variant="outline" onClick={handleRetry} className="flex-1">
                    <Mic className="mr-2 h-4 w-4" />
                    Try Again
                  </Button>
                  <Button variant="ghost" onClick={handleCancel} className="flex-1">
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {flowState === "confirming" && selectedItem && (
              <div className="space-y-4">
                {/* Back button */}
                <div className="flex items-center gap-2">
                  <Button 
                    variant="ghost" 
                    size="sm"
                    onClick={() => setFlowState("selecting_item")}
                    disabled={confirmMutation.isPending}
                    data-testid="button-back-to-selection"
                  >
                    <ArrowLeft className="mr-1 h-4 w-4" />
                    Back
                  </Button>
                </div>
                
                {originalTranscript && (
                  <div className="text-sm text-muted-foreground">
                    <p>Heard: "{originalTranscript}"</p>
                  </div>
                )}
                
                <div className="p-4 rounded-md bg-muted space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-medium">{selectedItem.label}</p>
                    <Badge variant="outline" className="text-xs capitalize">
                      {selectedItem.category}
                    </Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {selectedItem.locationName} / {selectedItem.folderName}
                  </p>
                  
                  {selectedItem.category === "consumable" && selectedItem.sundryTrackingMode !== "quantity" ? (
                    <div className="flex items-center gap-2 pt-2">
                      <span className="text-sm text-muted-foreground">Status:</span>
                      <Select value={editStatusChange} onValueChange={(v) => setEditStatusChange(v as typeof editStatusChange)}>
                        <SelectTrigger className="w-32" data-testid="select-status">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="filled">Filled</SelectItem>
                          <SelectItem value="good">Good</SelectItem>
                          <SelectItem value="mid">Mid</SelectItem>
                          <SelectItem value="low">Low</SelectItem>
                          <SelectItem value="empty">Empty</SelectItem>
                          <SelectItem value="ordered">Ordered</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 pt-2">
                        <Select value={editAction} onValueChange={(v) => setEditAction(v as typeof editAction)}>
                          <SelectTrigger className="w-24" data-testid="select-action">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="add">Add</SelectItem>
                            <SelectItem value="remove">Remove</SelectItem>
                            <SelectItem value="set">Set to</SelectItem>
                          </SelectContent>
                        </Select>
                        <div className="flex items-center gap-1">
                          <Button 
                            variant="outline" 
                            size="icon"
                            onClick={() => setEditQuantity(Math.max(editAction === "set" ? 0 : 1, editQuantity - 1))}
                            data-testid="button-qty-decrease"
                          >
                            <Minus className="h-4 w-4" />
                          </Button>
                          <Input
                            type="number"
                            min={editAction === "set" ? "0" : "1"}
                            value={editQuantity}
                            onChange={(e) => setEditQuantity(Math.max(editAction === "set" ? 0 : 1, parseInt(e.target.value) || 0))}
                            className="w-16 text-center"
                            data-testid="input-quantity"
                          />
                          <Button 
                            variant="outline" 
                            size="icon"
                            onClick={() => setEditQuantity(editQuantity + 1)}
                            data-testid="button-qty-increase"
                          >
                            <Plus className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    </>
                  )}
                  
                  <div className="pt-2 border-t border-border">
                    {selectedItem.category === "consumable" && selectedItem.sundryTrackingMode !== "quantity" ? (
                      <div className="flex items-center gap-2 text-sm">
                        <span className="text-muted-foreground">
                          {selectedItem.consumableStatus ? `Current: ${getStatusLabel(selectedItem.consumableStatus)}` : "Will set status to:"}
                        </span>
                        {selectedItem.consumableStatus && (
                          <>
                            <ChevronDown className="h-4 w-4 rotate-[-90deg]" />
                          </>
                        )}
                        <Badge variant="outline">{getStatusLabel(editStatusChange)}</Badge>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 text-sm">
                        <span className="text-muted-foreground">Current:</span>
                        <span>{selectedItem.quantity}</span>
                        <ChevronDown className="h-4 w-4 rotate-[-90deg]" />
                        <span className="font-medium">
                          {editAction === "set" 
                            ? editQuantity
                            : editAction === "remove"
                              ? Math.max(0, (selectedItem.quantity || 0) - editQuantity)
                              : (selectedItem.quantity || 0) + editQuantity}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
                
                {/* Action buttons - side by side with Confirm on right */}
                <div className="flex gap-2">
                  <Button 
                    variant="outline"
                    onClick={() => {
                      // Navigate to the item's folder with highlight query param
                      const targetUrl = `/location/${selectedItem.locationSlug}/${selectedItem.folderSlug}?highlight=${selectedItem.id}`;
                      handleCancel();
                      navigate(targetUrl);
                      // Dispatch custom event to notify location page to check highlight param
                      setTimeout(() => {
                        window.dispatchEvent(new CustomEvent('highlightCheck'));
                      }, 50);
                    }}
                    className="flex-1"
                    disabled={confirmMutation.isPending}
                    data-testid="button-go-to-item"
                  >
                    <ExternalLink className="mr-2 h-4 w-4" />
                    Go to Item
                  </Button>
                  <Button 
                    onClick={handleConfirm} 
                    className={`flex-1 transition-all duration-300 ${confirmSuccess ? "bg-green-600 hover:bg-green-600" : ""}`}
                    disabled={confirmMutation.isPending || confirmSuccess}
                    data-testid="button-confirm-voice"
                  >
                    {confirmMutation.isPending ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : confirmSuccess ? (
                      <Check className="h-5 w-5" />
                    ) : (
                      <>
                        <Check className="mr-2 h-4 w-4" />
                        Confirm
                      </>
                    )}
                  </Button>
                </div>
              </div>
            )}

            {/* Delete Item Confirmation */}
            {flowState === "confirm_delete" && selectedItem && (
              <div className="space-y-4">
                <div className="flex items-center gap-2">
                  <Button 
                    variant="ghost" 
                    size="sm"
                    onClick={() => setFlowState("selecting_item")}
                    disabled={deleteMutation.isPending}
                    data-testid="button-back-to-selection-delete"
                  >
                    <ArrowLeft className="mr-1 h-4 w-4" />
                    Back
                  </Button>
                </div>
                
                {originalTranscript && (
                  <div className="text-sm text-muted-foreground">
                    <p>Heard: "{originalTranscript}"</p>
                  </div>
                )}
                
                <div className="p-4 rounded-md bg-destructive/10 border border-destructive/30 space-y-3">
                  <div className="flex items-center gap-2 text-destructive">
                    <AlertTriangle className="h-5 w-5" />
                    <p className="font-medium">Delete Item?</p>
                  </div>
                  
                  <div className="space-y-1">
                    <p className="font-medium text-lg">{selectedItem.label}</p>
                    <p className="text-sm text-muted-foreground">
                      {selectedItem.locationName} / {selectedItem.folderName}
                    </p>
                  </div>
                  
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="capitalize">{selectedItem.category === "consumable" ? "sundries" : selectedItem.category}</Badge>
                    <Badge variant="secondary">
                      {selectedItem.category === "consumable" && selectedItem.sundryTrackingMode !== "quantity"
                        ? getStatusLabel(selectedItem.consumableStatus || "good")
                        : `Qty: ${selectedItem.quantity}`}
                    </Badge>
                  </div>
                  
                  <p className="text-sm text-destructive font-medium pt-2">
                    This action cannot be undone. The item will be permanently removed.
                  </p>
                </div>
                
                {/* Action buttons */}
                <div className="flex gap-2">
                  <Button 
                    variant="outline"
                    onClick={handleCancel}
                    className="flex-1"
                    disabled={deleteMutation.isPending}
                    data-testid="button-cancel-delete"
                  >
                    Cancel
                  </Button>
                  <Button 
                    variant="destructive"
                    onClick={handleDeleteConfirm} 
                    className={`flex-1 transition-all duration-300 ${confirmSuccess ? "bg-green-600 hover:bg-green-600" : ""}`}
                    disabled={deleteMutation.isPending || confirmSuccess}
                    data-testid="button-confirm-delete"
                  >
                    {deleteMutation.isPending ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : confirmSuccess ? (
                      <Check className="h-5 w-5" />
                    ) : (
                      <>
                        <Trash2 className="mr-2 h-4 w-4" />
                        Delete
                      </>
                    )}
                  </Button>
                </div>
              </div>
            )}

            {flowState === "error" && (
              <div className="flex flex-col items-center gap-4">
                <div className="w-16 h-16 rounded-full bg-destructive/20 flex items-center justify-center">
                  <AlertCircle className="w-8 h-8 text-destructive" />
                </div>
                <p className="text-center">{errorMessage || recordingError}</p>
                
                {/* Show transcript if we have one - allow editing */}
                {originalTranscript && (
                  <div className="w-full space-y-2">
                    {isEditingTranscript ? (
                      <div className="flex gap-2">
                        <Input
                          value={editedTranscript}
                          onChange={(e) => setEditedTranscript(e.target.value)}
                          placeholder="Edit transcript..."
                          className="flex-1"
                          data-testid="input-edit-transcript"
                        />
                        <Button onClick={handleSubmitEditedTranscript} data-testid="button-submit-transcript">
                          <Check className="h-4 w-4" />
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 justify-center">
                        <span className="text-sm text-muted-foreground">Heard: "{originalTranscript}"</span>
                        <Button 
                          variant="ghost" 
                          size="icon"
                          onClick={handleEditTranscript}
                          data-testid="button-edit-transcript"
                        >
                          <Edit2 className="h-4 w-4" />
                        </Button>
                      </div>
                    )}
                  </div>
                )}
                
                <div className="flex gap-2">
                  <Button onClick={handleRetry}>
                    <Mic className="mr-2 h-4 w-4" />
                    Try Again
                  </Button>
                  <Button variant="ghost" onClick={handleCancel}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
            
            {/* Recording mode toggle */}
            {(flowState === "ready" || flowState === "recording") && (
              <div className="flex items-center justify-center gap-3 pt-2 border-t">
                <Label htmlFor="recording-mode" className="text-sm text-muted-foreground flex items-center gap-1.5">
                  <Hand className="h-3.5 w-3.5" />
                  Hold to Talk
                </Label>
                <Switch
                  id="recording-mode"
                  checked={recordingMode === "tap"}
                  onCheckedChange={handleRecordingModeChange}
                  data-testid="switch-recording-mode"
                />
                <Label htmlFor="recording-mode" className="text-sm text-muted-foreground flex items-center gap-1.5">
                  Tap to Talk
                  <PointerIcon className="h-3.5 w-3.5" />
                </Label>
              </div>
            )}

            {/* Debug diagnostics panel - dev only or ?debugVoice=1 */}
            {isDebugMode && (lastBlobInfo || debugInfo) && (
              <Collapsible open={showDebug} onOpenChange={setShowDebug}>
                <CollapsibleTrigger asChild>
                  <Button 
                    variant="ghost" 
                    size="sm" 
                    className="w-full text-xs text-muted-foreground"
                    data-testid="button-toggle-debug"
                  >
                    {showDebug ? <ChevronUp className="h-3 w-3 mr-1" /> : <ChevronDown className="h-3 w-3 mr-1" />}
                    Debug Info
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="mt-2 p-3 rounded-md bg-muted text-xs font-mono space-y-1">
                    {lastBlobInfo && (
                      <>
                        <p><strong>Blob:</strong> {lastBlobInfo.type}, {lastBlobInfo.size} bytes</p>
                      </>
                    )}
                    {debugInfo && (
                      <>
                        {debugInfo.receivedMime && <p><strong>Received MIME:</strong> {debugInfo.receivedMime}</p>}
                        {debugInfo.receivedSize && <p><strong>Received Size:</strong> {debugInfo.receivedSize} bytes</p>}
                        {debugInfo.usedFormat && <p><strong>Format Used:</strong> {debugInfo.usedFormat}</p>}
                        {debugInfo.conversionAttempted && (
                          <p><strong>Conversion:</strong> {debugInfo.conversionError || "Success"}</p>
                        )}
                        {debugInfo.sttError && <p className="text-destructive"><strong>STT Error:</strong> {debugInfo.sttError}</p>}
                      </>
                    )}
                    {originalTranscript && <p><strong>Transcript:</strong> "{originalTranscript}"</p>}
                    {normalizedTranscript && normalizedTranscript !== originalTranscript && (
                      <p><strong>Normalized:</strong> "{normalizedTranscript}"</p>
                    )}
                    {usingBrowserSpeech && <p><strong>Fallback:</strong> Web Speech API</p>}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
