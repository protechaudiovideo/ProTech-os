# Rack illustrations

`EquipmentArt.tsx` matches saved manufacturer and model values in the rack and Settings gallery. Built-in equipment is drawn as flat, front-on SVGs. The previous WebP files remain available for older clients. Front artwork uploaded by a manager takes precedence. A failed upload falls back to the matched illustration. A model without artwork or an unverified rear panel gets a named chassis. Gallery display heights never override rack specifications.

To extend a model, verify its exact SKU and connector orientation first. Add the front illustration to the lookup and a gallery sample, then cover its aliases in `tests/server/rack-art.test.ts`. Draw repeated elements in `RackPanelArt.tsx` so a change in model or port count can update the illustration. Use solid fills and outlines for the chassis, fasteners, status lights and controls. Keep brand marks shared between models. Omit metal textures, gradients, beveled edges, reflections, glow and cast shadows. The illustrations show appearance only. Indicator lights, meters and small printed legends are illustrative. Always read job-specific assignments from Wiring.

## Required product intake

Follow [Estimating and engineering · Product links and manuals](https://app.notion.com/p/43eef63881a6817f8e43c9880dda3d69). Keep product, supplier and document links, the sales image, specifications and price review. Add the rack drawing for every new rack or shelf model. This applies to Inventory, CRM, estimator products and imports.

1. Read the saved record and its `rackArtwork`. Check [unresolved models](../../../../docs/mcp.md#rack-illustrations-and-mounting-checks) after imports. A known model gets the shared SVG immediately. A new identity stays pending until its drawing passes review. A catalog photo, price approval or upload alone cannot clear it.
2. Open the exact manufacturer's product page. Check the part number, region, variant, front, back, mount, rack units and usable depth against the installation guide. When only the series is known, keep the model pending. Use the approved ProTech panel for the company badge.
3. Register the reference URL, unique SKU and verified aliases in the relevant `shared/rack-*-models.ts` file. Leave unknown ratings empty. Keep shelf equipment separate from an included or separately sold bracket. Do not turn a tabletop product into an automatic rack assignment without an installation allowance.
4. Draw the front at its installed proportions, reusing the flat SVG components and brand marks in this folder. Draw the rear only when the connection panel is verified. Keep provisional backplates named. Map the reviewed renderer in `shared/rack-art.ts` and `EquipmentArt.tsx`.
5. Verify the gallery, actual rack and mirrored rear, including half-width and paired layouts on a phone. Run `npm run check` and `npm test -- tests/server/rack-art.test.ts tests/server/catalog-rack-art.test.ts tests/server/rack-mounts.test.ts` plus affected panel and wiring tests. The coverage test rejects a new library model with no registered art or a generic named front. Read the actual record again after release before reporting it complete.

### Mount references

- [Control4 CORE 3 installation guide](https://docs.control4.com/docs/product/core-3/dealer-installation-guide/english/latest/core-3-installation-guide-rev-b.pdf#page=1) lists both ears. [Sonos Amp](https://www.sonos.com/en-us/guides/amp), [RackStackMount](https://www.etsy.com/listing/1885000945/sonos-amp-rack-mount-for-1-amps), [Middle Atlantic](https://www.legrandav.com/products/accessories/rackmount_shelves/rsh_manufacturer_alliance_bundle/rsha-sonos-amp2) and the [Amp Multi kit](https://www.sonos.com/en-us/shop/amp-multi-rack-mount) establish distinct supports.
- Per-model manufacturer pages and manuals live beside the illustration profiles. Keep both sides and all SKU variants in the same review.

## References

- ProTech's catalog identified candidate models and supplied D-Tools product photo links for Araknis, Control4, Denon, Apple, WattBox, Strong, UniFi, Sonos, Episode and Q-SYS. The linked photos served as references only.
- ProTech Photos supplied the installed rack, vent pattern, router bracket, and promotional views of the badge. `ProTechPanel.tsx` combines the existing brand artwork, service icons and [public contact details](https://www.protechaudiovideo.com/contact-us). No job photo or site information ships with the app.
- [Araknis switch guide](https://help.snapone.com/an-2-320-pdf/PDF.pdf), [router guide](https://help.snapone.com/an-220-rt-pdf/220%20QSG%20PDF.pdf), [Control4 CORE 3 installation](https://docs.control4.com/docs/product/core-3/dealer-installation-guide/english/latest/core-3-installation-guide-rev-b.pdf) and [Luma 221 cutsheet](https://www.snapav.com/dx/api/dam/v1/collections/5aaae55a-0d38-4b01-a336-2c6f868283b7/items/061b7c4d-413e-4aca-9385-6dc54373cfbb/renditions/5c007d2a-7a4a-44b3-82be-ee764fe12538?binary=true) show the relevant connection faces.
- [WattBox 800 display](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/PowerManagement/Cutsheets/847346579-CutSheet-WB-800-FP.pdf), [12-outlet WattBox](https://www.snapav.com/shop/en/snapav/brand-wattbox/wb-800-ipvm-12) and [8-outlet rack strip](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/PowerManagement/ManualsAndGuides/WB-100-RSW-8_Manual.pdf) show the different panel arrangements. The 1100 and 1500 VA WattBox battery units share a front illustration.
- [Episode Dynamic manual, page 8](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Amplifiers/ManualsAndGuides/EA-DYN-XD-X00_191023_1520.pdf#page=8), [WattBox UPS manual, page 3](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/PowerManagement/ManualsAndGuides/WB-OVRC-UPS_Manual_200427tw.pdf#page=3) and [faceplate guide, page 3](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/PowerManagement/ManualsAndGuides/200-00731-A_WB-800-FP-QSG_DraftM.pdf#page=3) informed the rear illustrations.
- [Apple TV 4K third generation](https://support.apple.com/en-us/111839) shows the different Wi-Fi and Ethernet variants.
- Denon rear examples follow the general connection groups of the [X2800H](https://manuals.denon.com/AVRX2800H/NA/EN/pdf/AVRX2800H_NA_EN.pdf#page=23), [S970H](https://manuals.denon.com/AVRS970H/NA/EN/pdf/AVRS970H_NA_EN.pdf#page=24) and [S980H](https://manuals.denon.com/AVRS980H/NA/EN/pdf/AVRS980H_NA_EN.pdf#page=24). Fine detail and auxiliary inputs are simplified at rack scale.

- The [Araknis router](https://www.snapav.com/shop/en/snapav/routers/an-220-rt) and switch use one Araknis Networks outline. The Core Nano and Core 110f share a mark based on the [QSC Core Nano and Core 8 Flex manual](https://www.qsys.com/resource-files/productresources/dn/dsp_cores/q_dn_core_nano_8flex_usermanual.pdf).
- [AVPro Edge](https://www.avproglobal.com/products/ac-mx-42), [Origin Pro](https://originacoustics.com/product/proa250-1-amplifier/), [Barco](https://assets.barco.com/m/52583a0e36ddb066/original/TST-ClickShare-C-10-en-Spec-sheet.pdf) and [Global Caché](https://www.globalcache.com/files/docs/datasheet_itach_ip.pdf) informed the shelf equipment and printed legends. The [Xfinity X1 family](https://www.xfinity.com/support/articles/x1-hub-vs-companion-box) includes multiple enclosures. Its drawing and the generic mini PC are representative.
- [Control4 CORE 1](https://docs.control4.com/docs/product/core-1/dealer-installation-guide/english/latest/core-1-installation-guide-rev-b.pdf), CORE 3 and [CORE 5](https://docs.control4.com/docs/product/core-5/dealer-installation-guide/english/latest/core-5-installation-guide-rev-b.pdf) use one controller wordmark. Denon faces follow the front-panel illustrations in the manuals above. WattBox and OvrC marks are shared across their respective equipment.

### Catalog checks beyond rack categories

- Check mixers, video matrices, encoders, network hubs, modems and disc players by model even if their category never mentions a rack. Look for the hardware SKU. A driver sold for the same model is a separate software item.
- The [Just Add Power MC-TX1-RACK spec sheet](https://www.justaddpower.com/wp-content/uploads/2025/08/MC-TX1_Rack_Spec.pdf#page=2) shows three PoE feeds. Track A, B and C separately. Count only the control LAN port on the [OREI UHD48 matrix](https://www.orei.com/products/ultrahd-4k-60hz-over-single-cat6-7-cable-with-hdr-switcher). Its four CAT outputs connect directly to receivers.
- A generic stock label can describe more than one chassis. Check the model number before matching a Roku Ultra, Xfinity X1 box, recorder, patch panel or shelf. A rack illustration alone does not place a desktop device in every project.

### Automatic product lookup

Check [manufacturer specifications](../../../../docs/mcp.md#manufacturer-specifications) after adding a catalog product. In Proposals, reopen the product and expand **Manufacturer specs** to see the source and technical fields. If the status asks for review, check the exact brand, model and manufacturer URL. A family page may be useful for reference but cannot establish a variant without an exact match.

### Power at product intake

For every powered model, check the exact manufacturer's page and linked electrical specifications. Record input watts, the operating condition, and a direct source under `shared/power-data`. Keep zero for passive hardware. When the manufacturer omits consumption, record what is missing and the page checked. A generic description stays pending until the model is identified. Product identification and power research use product documentation.

* Use rated or maximum input when published. Mark test-load figures as typical and figures excluding PoE or drives as base. Both are planning values.
* Keep standby consumption, DC supply limits, PoE input and output capacity separate. Amplifier channel power, a UPS VA rating and a PDU outlet limit cannot establish AC draw.
* Run `tests/server/rack-power.test.ts` and `tests/server/catalog-rack-art.test.ts`. Check the saved product and the active [power review list](../../../../docs/mcp.md#rack-power) after release.
