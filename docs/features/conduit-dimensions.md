# Conduit calculator dimensions

Use the outside diameter of the whole cable jacket and the inside diameter of the tubing. Both are in millimeters in the [shared profiles](../../shared/conduit/profiles.ts). Trade sizes identify a product and do not measure its opening. Replace a preset with a custom size when the actual product differs.

## Cable jackets

Where a sheet gives a tolerance, the calculator uses the high end. The diameter excludes any connector or pulling hardware. The default Cat6 is Wirepath. UniFi Cat6 is a separate selection.

| Product and manufacturer sheet | Jacket in mm | Used in mm |
| --- | ---: | ---: |
| [Wirepath NST Cat6](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Wire/ManualsAndGuides/NST-CAT6-1000-XXX_Spec_Sheet.pdf) | 6.0 ± 0.2 | 6.2 |
| [Wirepath SP Cat6A](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/StructuredWiring/SupportDocuments/SP-CAT6A-1000-XX_190107.pdf) | 8.3 ± 0.2 | 8.5 |
| [Wirepath NST Cat6 plenum](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Cables/ManualsAndGuides/NST-CAT6PL-1000-XXX_Updated.pdf) | 5.6 ± 0.2 | 5.8 |
| [Wirepath SP Cat6 direct burial](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Cables/ManualsAndGuides/SP-CAT6-DB-1000_BLK_Spec_Sheet.pdf) | 6.7 ± 0.2 | 6.9 |
| [Wirepath SP 14/2](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Wire/ManualsAndGuides/SP-142-500-XXX.pdf) | 6.3 ± 0.2 | 6.5 |
| [Wirepath SP 14/4](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Wire/ManualsAndGuides/SP-144-500-XXX_Spec_Sheet.pdf) | 7.5 ± 0.2 | 7.7 |
| Wirepath NST 16/2 [500 ft](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Wire/ManualsAndGuides/NST-162-500-XXX_Spec_Sheet.pdf) and [1,000 ft](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Wire/ManualsAndGuides/NST-162-1000-XXX_Spec_Sheet.pdf) | 5.3 ± 0.3 | 5.6 |
| [Wirepath NST 16/4](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Wire/ManualsAndGuides/NST-164-500-XXX_Spec_Sheet.pdf) | 6.2 ± 0.3 | 6.5 |
| [Wirepath NST 12/2 direct burial](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Wire/ManualsAndGuides/12-2FX.pdf) | 7.8 ± 0.3 | 8.1 |
| [Wirepath SP 12/4 direct burial](https://www.snapav.com//dx/api/dam/v1/collections/8a62e91b-dcdf-494f-b85c-6537e5bcbeeb/items/40fa76c6-68c3-4847-a5a3-2b1b5934b49a/renditions/b7471bc7-d13d-4724-aa79-5c752810c260?binary=true) | 9.4 ± 0.3 | 9.7 |
| [Wirepath SP-LUT1 shade wire](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Wire/ManualsAndGuides/SP-LUT1-1000_500_Bulk_Wire_Spec_240513.pdf) | 5.8 | 5.8 |
| [Wirepath SB 22/2 plenum](https://www.snapav.com//dx/api/dam/v1/collections/8a62e91b-dcdf-494f-b85c-6537e5bcbeeb/items/daedcc16-c62e-4f72-881b-ff70271889e9/renditions/b0a27b02-609c-499d-844d-5b47abc896e0?binary=true) | 3.2 ± 0.3 | 3.5 |
| [Wirepath SP RG6](https://www.snapav.com/wcsstore/ExtendedSitesCatalogAssetStore/attachments/documents/Wire/ManualsAndGuides/SP-RG6-500-XXX.pdf) | 6.8 ± 0.2 | 7.0 |
| [Ubiquiti U-CABLE-C6-CMR](https://techspecs.ui.com/unifi/accessories/u-cable-c6-cmr) | 5.9 ± 0.2 | 6.1 |

The catalog describes the Wirepath shade wire as Lutron QSC-M. The preset uses the SP-LUT1 jacket. Verify the exact spool if using another QS cable.

Other cable profiles are estimates. The 16/6 LED value uses [SCP RGB-TW](https://scpcat5e.com/wp-content/uploads/16-6-RGBTW-BK.pdf) as a comparison for ICE. The LMR-400 value uses [Times Microwave](https://timesmicrowave.com/cables/lmr-400-coax-cables/) as a comparison for [Bolton400](https://boltontechnical.com/products/500-foot-spool-bolton400-lmr400-equivalent-low-loss-cable-black-jacket) and other equivalents. Neither comparison verifies the diameter of the stocked product. Other generic estimates are planning assumptions. Confirm jacket sizes before ordering.

## Conduit bores

The shared profiles convert published inch values using 25.4 mm per inch. The calculator does not infer an opening from the trade size or pipe outside diameter.

| Type and manufacturer sheet | Dimension used |
| --- | --- |
| [Western Tube EMT](https://www.westerntube.com/wp-content/uploads/2018/01/Electrical-Conduit-Brochure.pdf) | Nominal inside diameter |
| [CANTEX PVC Schedule 40 and 80](https://www.cantexinc.com/Portals/0/CANTEX-Full-Line-PVC-Electrical-Product-Catalog-July-2025.pdf?ver=y43Dl8Z2nnxgvlFfEtuuog%3D%3D) | Minimum inside diameter in the July 2025 catalog |
| [CANTEX EZ Flex ENT](https://www.cantexinc.com/Portals/0/CANTEX-EZ-Flex-ENT-Electrical-Nonmetallic-Tubing-Sell-Sheet.pdf) | Minimum inside diameter |
| [Southwire Galflex RWS flexible metal](https://cabletechsupport.southwire.com/en/cablespec/download_cable/?cable=51801&country=US) | Minimum inside diameter |
| [Electri-Flex LT liquidtight metal](https://www.electriflex.com/wp-content/uploads/2019/08/LT-mini-catalog.pdf) | Minimum inside diameter |
| [Electri-Flex NM liquidtight nonmetallic](https://www.electriflex.com/wp-content/uploads/2016/07/Type-NM-Non-Metallic-Flex-Conduit-_-Electri-Flex-3.pdf) | Minimum inside diameter |
| [Atkore smooth wall HDPE SDR 11](https://dam.atkore.com/api/public/content/d237ac9b3871460bb9f895c0b276d9ad?v=e2250e5c) | Approximate inside diameter, flagged as an estimate |

- **¾-inch ENT** uses 0.744 inches from the EZ Flex sheet, the smaller value compared with 0.774 inches on the [CANTEX drawing](https://www.cantexinc.com/Portals/0/Documents/drawings/EZ%20FLEX%20ENT.pdf).
- **3½-inch Schedule 80** needs a custom bore. The CANTEX table gives 3.486 inches, which exceeds the opening possible with a 4.000-inch outer diameter and two walls at least 0.318 inches thick.
- **Other corrugated tubing** such as [ADI orange low-voltage tubing](https://cdn.adiglobaldistribution.us/pim/Original/10059/0E-RG100100_Product-Data-Sheet.pdf) may show only a trade size. Enter the measured or documented clear bore instead of assuming the ENT dimensions apply.

Fill is a planning estimate. It cannot confirm connector clearance, pulling conditions, or code compliance.
