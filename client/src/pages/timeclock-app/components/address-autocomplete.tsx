import { useState, useEffect, useRef } from "react";
import { Input } from "@/components/ui/input";
import { AlertCircle, Loader2, MapPin } from "lucide-react";
import { searchAddresses, type AddressSuggestion } from "@/pages/timeclock-app/lib/geocoding";
import { cn } from "@/pages/timeclock-app/lib/utils";

interface AddressAutocompleteProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  coords?: { latitude: number; longitude: number } | null;
  "data-testid"?: string;
}

export function AddressAutocomplete({
  value,
  onChange,
  placeholder = "Start typing an address...",
  className,
  coords,
  "data-testid": testId,
}: AddressAutocompleteProps) {
  const [inputValue, setInputValue] = useState(value);
  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [highlight, setHighlight] = useState(-1);
  const listId = `${testId || "address"}-suggestions`;
  const [isLoading, setIsLoading] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const requestSequenceRef = useRef(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const suggestionsRef = useRef<HTMLDivElement>(null);
  const inputValueRef = useRef(value);

  useEffect(() => {
    if (value === inputValueRef.current) return;
    inputValueRef.current = value;
    ++requestSequenceRef.current;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    requestRef.current?.abort();
    setInputValue(value);
    setSuggestions([]);
    setShowSuggestions(false);
    setError(null);
    setHasSearched(false);
    setIsLoading(false);
  }, [value]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    requestRef.current?.abort();
  }, []);

  // Radix dialogs listen on document capture. Let Escape dismiss the focused
  // address list before it can dismiss the unsaved time entry behind it.
  useEffect(() => {
    if (!showSuggestions) {
      setHighlight(-1);
      return;
    }
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !(event.target instanceof Node) ||
        !containerRef.current?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      setShowSuggestions(false);
    };
    window.addEventListener("keydown", dismiss, true);
    return () => window.removeEventListener("keydown", dismiss, true);
  }, [showSuggestions]);

  useEffect(() => {
    if (highlight >= 0) suggestionsRef.current?.children[highlight]?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  useEffect(() => {
    if (showSuggestions && (suggestions.length > 0 || error)) {
      const frame = requestAnimationFrame(() => suggestionsRef.current?.scrollIntoView({ block: "nearest" }));
      return () => cancelAnimationFrame(frame);
    }
  }, [showSuggestions, suggestions, error]);

  const handleInputChange = (newValue: string, updateValue = true) => {
    setHighlight(-1);
    inputValueRef.current = newValue;
    setInputValue(newValue);
    if (updateValue) onChange(newValue);
    const trimmedValue = newValue.trim();
    const sequence = ++requestSequenceRef.current;

    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
    requestRef.current?.abort();
    setError(null);
    setHasSearched(false);

    if (trimmedValue.length >= 3) {
      setIsLoading(true);
      setSuggestions([]);
      setShowSuggestions(true);
      debounceRef.current = setTimeout(async () => {
        const controller = new AbortController();
        requestRef.current = controller;
        try {
          const results = await searchAddresses(trimmedValue, coords, controller.signal);
          if (sequence !== requestSequenceRef.current) return;
          setSuggestions(results);
          setHasSearched(true);
        } catch (searchError) {
          if (controller.signal.aborted || sequence !== requestSequenceRef.current) return;
          setSuggestions([]);
          setHasSearched(true);
          setError(searchError instanceof Error
            ? searchError.message
            : "Address search is temporarily unavailable.");
        } finally {
          if (sequence === requestSequenceRef.current) setIsLoading(false);
        }
      }, 300);
    } else {
      setSuggestions([]);
      setShowSuggestions(false);
      setIsLoading(false);
    }
  };

  const handleSuggestionClick = (suggestion: AddressSuggestion) => {
    ++requestSequenceRef.current;
    requestRef.current?.abort();
    inputValueRef.current = suggestion.formattedAddress;
    setInputValue(suggestion.formattedAddress);
    onChange(suggestion.formattedAddress);
    setSuggestions([]);
    setShowSuggestions(false);
    setError(null);
    setHasSearched(false);
    setIsLoading(false);
  };

  const hasStatus = isLoading || error || hasSearched;

  return (
    <div ref={containerRef} className="relative min-w-0 max-w-full">
      <div className="relative min-w-0">
        <Input
          value={inputValue}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Tab") setShowSuggestions(false);
            if (!suggestions.length) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setShowSuggestions(true);
              setHighlight(index => event.key === "ArrowDown"
                ? (index + 1) % suggestions.length
                : index <= 0 ? suggestions.length - 1 : index - 1);
            } else if (event.key === "Enter" && showSuggestions && suggestions[highlight]) {
              event.preventDefault();
              handleSuggestionClick(suggestions[highlight]);
            }
          }}
          onFocus={() => {
            if (inputValue.trim().length >= 3 && (suggestions.length > 0 || hasStatus)) {
              setShowSuggestions(true);
            } else if (inputValue.trim().length >= 3) {
              handleInputChange(inputValue, false);
            }
          }}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showSuggestions}
          aria-controls={showSuggestions ? listId : undefined}
          aria-activedescendant={showSuggestions && suggestions[highlight] ? `${listId}-${highlight}` : undefined}
          placeholder={placeholder}
          className={cn("min-w-0 max-w-full pr-8", className)}
          aria-label="Address"
          data-testid={testId}
        />
        {isLoading && (
          <Loader2 className="absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground animate-spin" />
        )}
      </div>
      
      {showSuggestions && (
        <div
          ref={suggestionsRef}
          id={listId}
          role="listbox"
          className="relative z-10 min-w-0 w-full mt-1 bg-popover text-popover-foreground border rounded-lg shadow-lg max-h-40 sm:max-h-60 overflow-y-auto overscroll-contain"
          data-testid="address-suggestions"
        >
          {isLoading && suggestions.length === 0 && (
            <div className="p-3 text-sm text-muted-foreground flex items-center gap-2" role="status">
              <Loader2 className="h-4 w-4 animate-spin" />
              Searching addresses…
            </div>
          )}
          {!isLoading && error && (
            <div className="p-3 text-sm text-destructive flex items-start gap-2" role="alert">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
          {!isLoading && !error && hasSearched && suggestions.length === 0 && (
            <div className="p-3 text-sm text-muted-foreground" role="status">
              No matching addresses found. You can keep the address you typed.
            </div>
          )}
          {suggestions.map((suggestion, index) => (
            <button
              key={suggestion.placeId || `${suggestion.formattedAddress}-${index}`}
              type="button"
              role="option"
              id={`${listId}-${index}`}
              aria-selected={highlight === index}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => handleSuggestionClick(suggestion)}
              className="w-full p-3 text-left hover-elevate flex items-start gap-2 border-b last:border-b-0 aria-selected:bg-brand-soft aria-selected:text-brand-ink"
              data-testid={`suggestion-address-${index}`}
            >
              <MapPin className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium [overflow-wrap:anywhere]">{suggestion.formattedAddress}</div>
                {suggestion.displayName !== suggestion.formattedAddress && (
                  <div className="text-xs text-muted-foreground truncate">{suggestion.displayName}</div>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
