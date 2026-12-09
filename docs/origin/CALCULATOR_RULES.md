# Origin Acoustics ProA Speaker Calculator — Complete Rules

> ProTech OS copy of the app's `CALCULATOR_RULES.md` (protech-origin-calculator @ 6dd6ad9). Changed for
> ProTech OS: §5 uses the one load scale Ben chose (D-13); §15 gives the module's API path; §16.1 covers
> Hi-Z groups too (A-ORG-09); notes in §17 where the app's code differs from this text. The engine is
> `server/origin/engine.ts`; `tests/server/origin-engine.test.ts` checks it against the app's own outputs.

## 1. Data Source

All speaker and amplifier data comes exclusively from the master spreadsheet (`Origin_Speaker_Calculator_Updated_(6)_1774193137286.xlsx`), seeded into the PostgreSQL database. No hardcoded values. The calculator reads from the `speaker_specs` and `amplifier_specs` tables at runtime.

---

## 2. Amplifier Catalog (20 models)

### 2.1 ProA 1RU Series

| Model | Lo-Z Ch | Hi-Z Ch | 8Ω W/ch | 4Ω W/ch | 2Ω W/ch | Hi-Z W/ch (70V) | BTL 8Ω | BTL 4Ω | BTL 70V | Price | Dante |
|-------|---------|---------|---------|---------|---------|-----------------|--------|--------|---------|-------|-------|
| ProA125.1 | 2 | 1 | 60 | 60 | — | 125 | — | — | — | $914 | No |
| ProA125.1D | 2 | 1 | 60 | 60 | — | 125 | — | — | — | $1,183 | Yes |
| ProA125.2 | 4 | 2 | 60 | 60 | — | 125 | — | — | — | $1,290 | No |
| ProA125.2D | 4 | 2 | 60 | 60 | — | 125 | — | — | — | $1,559 | Yes |
| ProA125.4 | 8 | 4 | 60 | 60 | — | 125 | — | — | — | $2,204 | No |
| ProA250.1 | 2 | 1 | 125 | 125 | — | 250 | — | — | — | $1,237 | No |
| ProA250.1D | 2 | 1 | 125 | 125 | — | 250 | — | — | — | $1,505 | Yes |
| ProA250.2 | 4 | 2 | 125 | 125 | — | 250 | — | — | — | $1,774 | No |
| ProA250.2D | 4 | 2 | 125 | 125 | — | 250 | — | — | — | $2,043 | Yes |
| ProA250.4 | 8 | 4 | 125 | 125 | — | 250 | — | — | — | $3,064 | No |

### 2.2 ProA 2RU Series

| Model | Lo-Z Ch | Hi-Z Ch | 8Ω W/ch | 4Ω W/ch | 2Ω W/ch | Hi-Z W/ch (70V) | BTL 8Ω | BTL 4Ω | BTL 70V | Price | Dante |
|-------|---------|---------|---------|---------|---------|-----------------|--------|--------|---------|-------|-------|
| ProA1000.1 | 2 | 1 | 250 | 500 | 500 | — (use BTL 70V: 1000) | 1000 | 1000 | 1000 | $2,097 | No |
| ProA1000.1D | 2 | 1 | 250 | 500 | 500 | — (use BTL 70V: 1000) | 1000 | 1000 | 1000 | $2,365 | Yes |
| ProA1000.2 | 4 | 2 | 250 | 500 | 500 | — (use BTL 70V: 1000) | 1000 | 1000 | 1000 | $2,957 | No |
| ProA1000.2D | 4 | 2 | 250 | 500 | 500 | — (use BTL 70V: 1000) | 1000 | 1000 | 1000 | $3,225 | Yes |
| ProA1000.4 | 8 | 4 | 250 | 500 | 500 | — (use BTL 70V: 1000) | 1000 | 1000 | 1000 | $4,999 | No |
| ProA1200.1 | 2 | 1 | 400 | 750 | 750 | — (use BTL 70V: 1200) | 1500 | 1500 | 1200 | $2,312 | No |
| ProA1200.1D | 2 | 1 | 400 | 750 | 750 | — (use BTL 70V: 1200) | 1500 | 1500 | 1200 | $2,580 | Yes |
| ProA1200.2 | 4 | 2 | 400 | 750 | 750 | — (use BTL 70V: 1200) | 1500 | 1500 | 1200 | $3,279 | No |
| ProA1200.2D | 4 | 2 | 400 | 750 | 750 | — (use BTL 70V: 1200) | 1500 | 1500 | 1200 | $3,548 | Yes |
| ProA1200.4 | 8 | 4 | 400 | 750 | 750 | — (use BTL 70V: 1200) | 1500 | 1500 | 1200 | $5,590 | No |

### 2.3 Dante Variant Rules

- Dante models add a "D" suffix to the base model name (e.g., ProA125.1 → ProA125.1D).
- Dante adds exactly **$268** to the base price.
- The following models have **NO Dante variant**: ProA1000.4, ProA125.4, ProA1200.4, ProA250.4 (all .4 models).
- When `requireDante=true`, only Dante models are considered. When `requireDante=false`, only non-Dante models are considered.
- If no Dante model can serve the load but a non-Dante model can, the system returns a warning: "A suitable amplifier exists but is not available in a Dante variant."

---

## 3. Impedance Modes

Every speaker group is assigned one of two impedance modes:

### 3.1 Lo-Z (Low Impedance)

- Speakers are wired in parallel on a channel.
- Load impedance = speaker impedance ÷ number of speakers on that channel.
- Power per speaker = speaker's RMS watts rating.
- Channel load = speakers_per_channel × speaker_RMS_watts.
- Amp watts looked up by effective load impedance: ≥8Ω → use 8Ω rating, ≥2Ω → use 4Ω rating, <2Ω → rejected.

### 3.2 Hi-Z (High Impedance / 70V Constant Voltage)

- Speakers connect via transformer taps at a selected wattage (e.g., 25W, 60W).
- If no tap wattage is specified, defaults to **25W**.
- Channel load = speakers_per_channel × tap_wattage.
- Hi-Z always uses **bridged pairs** (2 physical channels per Hi-Z output).
- Amp watts for Hi-Z: first check `powerPerChannel["70V"]`; if 0, fall back to `btlPower["70V"]`.

### 3.3 Per-Channel Mode Support

ALL ProA amps support per-channel Hi-Z/Lo-Z mode selection. A single amp can have some channels in Lo-Z mode and others in Hi-Z (bridged) mode simultaneously. This is critical for mixed zones.

---

## 4. Speakers Per Channel (Lo-Z)

The maximum number of Lo-Z speakers that can share one channel is determined by the speaker's impedance:

| Speaker Impedance | Max Speakers/Channel | Resulting Load Impedance |
|-------------------|---------------------|--------------------------|
| ≤ 4Ω | 1 | Same as speaker |
| 8Ω | 2 | 4Ω |
| 16Ω | 4 | 4Ω |
| ≥ 32Ω | 8 | 4Ω |

Formula: `parallel impedance = speaker_impedance / speaker_count`

---

## 5. Utilization and Status Labels

Utilization = (channel_load_watts / amp_channel_watts) × 100%

One scale for the engine, the screen and the PDF (decision D-13, Dec 9 2026). These are the
calculator's own cutoffs, the ones it picks amplifiers by. (The app's PDF and this document used
> 95 / > 85 / ≥ 60 / ≥ 30 with a "safe" band; that scale is gone.)

| Utilization Range | Status Label | Color Indicator |
|-------------------|-------------|-----------------|
| ≥ 90% | `risk` (Risk) | Red — near or at clipping |
| ≥ 85% to 90% | `high` (High) | Orange |
| ≥ 80% to 85% | `aboveTarget` (Above Target) | Orange — the card offers a cheaper-headroom "optimal" amp |
| ≥ 30% to 80% | `optimal` (Optimal) | Green — ideal operating range |
| < 30% | `oversized` (Oversized) | Blue — amp is too large |

### 5.1 The 85% Maximum Utilization Rule (CRITICAL)

- No channel assignment may exceed **85% utilization** during amp selection.
- During the `computeChannelDistribution` phase, candidate configurations are rejected if `(channelLoad / ampWatts * 100) > 85`.
- During `selectCostOptimalAmp`, candidates with utilization > 85% are sorted to the bottom (deprioritized).
- This is a **hard ceiling for selection**, not just a display label. An amp that would run above 85% is not selected even if it's cheaper.

---

## 6. BTL (Bridge-Tied Load) Mode

### 6.1 When BTL Is Used

BTL mode is used for Lo-Z speakers only, as a fallback when no amp can handle the load in normal (unbridged) mode. Hi-Z mode always uses bridged pairs inherently but is not called "BTL" — it's just how 70V works.

### 6.2 BTL Pair Rules

- Bridge pairs use **fixed adjacent odd/even channels**: 1&2, 3&4, 5&6, 7&8.
- Each BTL pair counts as 2 physical channels but produces 1 output.
- BTL power ratings are separate from normal ratings (stored in `btlPower`).
- BTL is only available on amps where `hasBtl = true` (ProA1000.x and ProA1200.x series).

### 6.3 BTL Impedance

- BTL at ≥8Ω → use `btlPower["8ohm"]`
- BTL at ≥4Ω → use `btlPower["4ohm"]`
- BTL at <4Ω → rejected (returns 0W)

### 6.4 BTL Deprioritization

In both price and consolidation optimization modes, non-BTL solutions are always preferred over BTL solutions (BTL is sorted after non-BTL in the viable candidates list).

### 6.5 Mixed Normal + BTL on the Same Amp

When selecting an amp for a zone, the system evaluates each Lo-Z demand independently and picks the cheapest mode (normal first, BTL second) on a **per-demand** basis. This means a single amp can serve some demands in normal mode and others in BTL mode at the same time, as long as:

- Total channels used ≤ amp's Lo-Z channel count
- Each BTL demand consumes one full pair (Ch 1+2, 3+4, 5+6, or 7+8)
- BTL pairs needed ≤ floor(channels / 2)

Example: a zone with 2× LSH60 (75W @ 8Ω) + 1× 10BP sub (300W @ 8Ω) on a ProA1000.2 (250W/ch normal, 1000W BTL @ 8Ω):
- Ch 1: LSH60 normal (75W / 250W = 30%)
- Ch 2: LSH60 normal (75W / 250W = 30%)
- Ch 3+4: sub in BTL (300W / 1000W = 30%)

This avoids upgrading to a larger amp (e.g. ProA1200.2 at $3,279) just because one demand exceeds the smaller amp's normal-mode rating, when the bridged pair on the smaller amp can handle it.

---

## 7. Impedance Stability

Before assigning speakers to an amp channel, the system checks impedance stability:

| Condition | Result |
|-----------|--------|
| loadZ ≥ amp.minImpedancePerChannel | `valid` |
| loadZ ≥ amp.minImpedancePerChannel × 0.75 | `warning` (design caution) |
| loadZ < amp.minImpedancePerChannel × 0.75 | `rejected` (amp cannot be used) |

Minimum impedance per channel by series:
- **1RU Series** (ProA125.x, ProA250.x): min 4Ω (supports 4Ω and 8Ω loads)
- **2RU Series** (ProA1000.x, ProA1200.x): min 2Ω (supports 2Ω, 4Ω, and 8Ω loads)

---

## 8. Channel Assignment Rules

### 8.1 Bridged Channel Allocation

Both Hi-Z and BTL outputs consume channels in adjacent pairs starting from odd numbers: 1&2, 3&4, 5&6, 7&8.

### 8.2 Lo-Z Channel Allocation

Lo-Z outputs consume 1 channel each. A Lo-Z channel cannot be assigned to a channel that is part of a bridged pair already in use.

### 8.3 Mixed Mode on One Amp

A single amp can have:
- Some channels assigned Lo-Z (single channel each)
- Some channel pairs assigned Hi-Z or BTL (bridged pairs)
- A Lo-Z channel cannot share a pair with a bridged channel

Example on an 8-channel amp: Ch1&2 = Hi-Z bridged, Ch3 = Lo-Z, Ch4 = Lo-Z, Ch5&6 = Hi-Z bridged, Ch7 = Lo-Z, Ch8 = Lo-Z.

---

## 9. Optimization Modes

### 9.1 Price Optimization (Default)

Selects the cheapest total amp cost. Sort order for viable candidates:
1. Utilization ≤ 85% preferred over > 85%
2. Non-BTL preferred over BTL
3. Lower total cost (price × units_needed)
4. Fewer amp units
5. Lower watts per channel (smallest sufficient amp)

### 9.2 Consolidation Optimization

Minimizes the number of physical amp units. Sort order:
1. Utilization ≤ 85% preferred over > 85%
2. Non-BTL preferred over BTL
3. Fewer amp units
4. More channels per amp (bigger amps preferred)
5. Lower total cost as tiebreaker

### 9.3 Dual-Strategy Comparison

When `optimizeFor = "price"` and there are **multiple zones**, the system runs BOTH price and consolidation strategies in parallel, then returns whichever produces the lower total cost. This catches cases where consolidation (fewer bigger amps) is actually cheaper.

---

## 10. Zone Constraints

### 10.1 Zone Integrity Rule

All speakers in a single zone should ideally be served by the same amplifier. The system actively tries to keep each zone on one amp:

1. First, try to fit the entire zone on an existing amp that has spare capacity.
2. If that fails, select a new amp that can handle all the zone's demands.
3. Only if no single amp can serve the whole zone does the system split by impedance mode (Lo-Z demands on one amp, Hi-Z demands on another).
4. As a last resort, individual speaker groups get their own amp assignments.

### 10.2 Zone Sort Order

Zones are processed in order of highest power demand first (then most channels needed), so the most demanding zones get first pick of amp capacity.

### 10.3 Consolidation Pass

After initial assignment, the system tries to merge amps:
- If all demands from amp A can fit on amp B, amp A is eliminated.
- If combining two amps' demands would fit a single larger amp, upgrade to that amp **whenever the single amp costs less than $200 more than the two amps combined** (i.e. `singleAmpPrice - (ampA + ampB) < $200`). This always prefers a single amplifier when the price penalty is small (fewer boxes, less rack space, simpler wiring), even if the multi-amp combo is technically a few dollars cheaper.
- Consolidation never increases zone splitting (never moves a zone's speakers to a different amp if that would put the zone across more amps than before).

### 10.4 Downsize Pass

After consolidation, if an amp has unused channels, the system checks whether a smaller (cheaper) amp could serve the same demands. If so, it downsizes.

---

## 11. Hi-Z Distribution Optimization

For Hi-Z speaker groups, the system optimizes how many speakers to put on each bridged Hi-Z output:

1. Try all possible speakers-per-channel values from 1 up to max (limited by biggest amp's 70V capacity ÷ tap wattage).
2. For each option, calculate the required physical channels (hiZ_outputs × 2).
3. Filter to amps that: (a) have enough physical channels, (b) have enough 70V watts, (c) stay ≤ 85% utilization.
4. Pick the speakers-per-channel value that results in the **cheapest amp cost**.

Example: 4× speakers at 60W tap:
- 4 per channel = 240W load, needs 1 bridged pair (2 ch) → requires ProA1000.1 ($2,097)
- 2 per channel = 120W load, needs 2 bridged pairs (4 ch) → ProA250.2 ($1,774) ✓ WINNER
- 1 per channel = 60W load, needs 4 bridged pairs (8 ch) → ProA125.4 ($2,204)

---

## 12. Lo-Z Distribution Optimization

For Lo-Z speaker groups, the system optimizes speakers-per-channel:

1. Try all values from 1 to max (per Section 4).
2. For each, compute parallel impedance and channel load.
3. Filter to amps that are stable at that impedance, have enough watts, and stay ≤ 85%.
4. Pick the speakers-per-channel value that yields the **cheapest total cost** (amp price × units needed).
5. If no normal mode works, try BTL mode with 1 speaker per output (2 channels per speaker).

---

## 13. Power Lookup Rules

### 13.1 Lo-Z Power Lookup

Based on effective load impedance after paralleling speakers:
- Load ≥ 8Ω → use `powerPerChannel["8ohm"]`
- Load ≥ 2Ω (but < 8Ω) → use `powerPerChannel["4ohm"]`
- Load < 2Ω → rejected (returns 0W, amp not viable)

### 13.2 Hi-Z Power Lookup

- First check `powerPerChannel["70V"]` (1RU series has this: 125W for ProA125.x, 250W for ProA250.x)
- If that is 0 (2RU series), fall back to `btlPower["70V"]` (1000W for ProA1000.x, 1200W for ProA1200.x)
- This means 2RU amps do Hi-Z via their bridged 70V capability

### 13.3 BTL Power Lookup (Lo-Z only)

- Load ≥ 8Ω → `btlPower["8ohm"]`
- Load ≥ 4Ω → `btlPower["4ohm"]`
- Load < 4Ω → 0W (rejected)

---

## 14. Speaker Data

134 speakers seeded from the spreadsheet. Key fields per speaker:
- `powerWatts` — RMS power rating (defaults to 60W if null)
- `impedanceOhms` — nominal impedance (defaults to 8Ω if null)
- `hasLowZ` / `hasHiZ` — whether the speaker supports each mode
- `hiZTaps` — array of available transformer tap wattages with voltages
- `isSubwoofer` — boolean flag
- `category` — speaker category/type
- `series` / `manufacturer` — speaker series and brand

---

## 15. API Contract

### 15.1 Request

`POST /api/origin/calculate/project` (ProTech OS; the app's path was `/api/calculate/project`)

```json
{
  "requireDante": false,
  "optimizeFor": "price",
  "zones": [
    {
      "name": "Zone Name",
      "speakerGroups": [
        {
          "speakerId": "111",
          "quantity": 4,
          "impedanceMode": "hiZ",
          "tapWattage": 60
        }
      ]
    }
  ]
}
```

- `requireDante`: boolean — only consider Dante amps if true
- `optimizeFor`: "price" (default) or "consolidation"
- `zones[].speakerGroups[].impedanceMode`: "lowZ" or "hiZ"
- `zones[].speakerGroups[].tapWattage`: number or null (Hi-Z only; defaults to 25W)

### 15.2 Response

```json
{
  "amplifierRack": [
    {
      "amplifierName": "ProA250.2",
      "amplifierDante": false,
      "quantity": 1,
      "totalChannels": 4,
      "channelAssignments": [
        {
          "channelNumber": 1,
          "zoneName": "Main Area",
          "speakerName": "PC60",
          "speakerCount": 2,
          "impedanceMode": "hiZ",
          "btlMode": false,
          "channelLoadWatts": 120,
          "ampChannelWatts": 250,
          "utilizationPercent": 48,
          "speakerImpedanceOhms": 8,
          "loadImpedanceOhms": null
        }
      ],
      "powerUtilizationPercent": 48,
      "status": "optimal",
      "totalCost": 1774,
      "danteWarning": null
    }
  ],
  "totalAmplifiers": 1,
  "totalCost": 1774,
  "requireDante": false,
  "zoneDetails": [...]
}
```

---

## 16. Edge Cases and Constraints

1. **Quantity = 0**: groups with quantity 0 or less are skipped entirely. (The app skipped only Lo-Z groups; a Hi-Z group of 0 bought an empty amp — A-ORG-09.)
2. **No viable amp**: If no amplifier can meet the power/impedance requirements, the demand is marked `failed` with `failureReason`.
3. **Speaker not found**: If a speakerId doesn't exist in the database, the speaker group is silently skipped.
4. **Null power/impedance**: Speaker power defaults to 60W; impedance defaults to 8Ω.
5. **Null tap wattage**: Hi-Z tap defaults to 25W.
6. **Null amp price**: Amps without prices are treated as Infinity cost during sorting (always last choice).
7. **Single zone**: When there's only 1 zone, only the requested optimization mode runs (no dual-strategy comparison).
8. **Multiple zones**: Both price and consolidation strategies are run; cheapest total cost wins.

---

## 17. Verified Test Cases

### Test A: 4× PC60 at 60W Hi-Z tap
- Expected: **ProA250.2, $1,774** — 2 bridged pairs, 240W of 500W = 48% overall.
- The app's code splits the speakers 3 + 1 (180W and 60W per pair, 72% and 24%), not 2 + 2 as first written here: when two splits cost the same it keeps the one with more speakers per output. ProTech OS keeps the code's behaviour.
- NOT ProA1000.1 ($2,097) which would pack all 4 on 1 pair at 240W.

### Test B: 4× PC60 at default (25W) Hi-Z tap
- Expected: **ProA125.1, $914** — 4 speakers on 1 Hi-Z output, 100W/125W = 80% utilization.

### Test C: 4× PS80 Hi-Z
- Expected: **ProA125.1, $914** — 4 speakers on 1 Hi-Z output, 100W/125W = 80% utilization.

### Test D: Mixed zone (Lo-Z + Hi-Z on same zone)
- Hi-Z and Lo-Z speakers in the same zone should stay on one amp when possible.
- Zone integrity is maintained — no zone should be split across more amps than necessary.

### Test E: Dante required, no Dante variant available
- Should return `danteWarning` message when a non-Dante amp could serve the load but no Dante equivalent exists.
