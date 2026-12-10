import { Input } from "@/pages/protrack-app/components/ui/input";
import { Button } from "@/pages/protrack-app/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/pages/protrack-app/components/ui/dropdown-menu";
import { Search, Filter, Check } from "lucide-react";
import type { Carrier } from "@shared/schema/protrack";

interface PackageFiltersProps {
  search: string;
  onSearchChange: (value: string) => void;
  carrierFilter: Carrier | "all";
  onCarrierChange: (value: Carrier | "all") => void;
}

const carrierOptions: { value: Carrier | "all"; label: string }[] = [
  { value: "all", label: "All Carriers" },
  { value: "fedex", label: "FedEx" },
  { value: "ups", label: "UPS" },
  { value: "usps", label: "USPS" },
  { value: "amazon", label: "Amazon" },
  { value: "other", label: "Other" },
];

export function PackageFilters({
  search,
  onSearchChange,
  carrierFilter,
  onCarrierChange,
}: PackageFiltersProps) {
  const activeFilter = carrierOptions.find(o => o.value === carrierFilter);
  
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="relative w-48">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          placeholder="Search..."
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          className="pl-9"
          data-testid="input-search"
        />
      </div>
      
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button 
            variant={carrierFilter !== "all" ? "default" : "outline"} 
            size="sm"
            data-testid="button-carrier-filter"
          >
            <Filter className="h-4 w-4 mr-1" />
            {carrierFilter !== "all" ? activeFilter?.label : "Filter"}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {carrierOptions.map((option) => (
            <DropdownMenuItem 
              key={option.value} 
              onClick={() => onCarrierChange(option.value)}
              className="flex items-center justify-between gap-2"
            >
              {option.label}
              {carrierFilter === option.value && <Check className="h-4 w-4" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
