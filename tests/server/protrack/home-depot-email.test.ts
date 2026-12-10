// Ported unchanged from the Replit app's server/home-depot-email.test.ts (node:test → vitest; imports point at server/protrack/).
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  extractHomeDepotJobPO, extractHomeDepotItemName,
  isDirtyHomeDepotPO, shouldUpgradeHomeDepotName,
} from '../../../server/protrack/home-depot-email';

// All examples are synthetic; live Gmail fixture access is unavailable.
const first = '1Z999AA10123456784';
const second = '1Z999AA10123456785';

test('HTML field boundaries preserve people and job names without leaking other fields', () => {
  const html = `<style>@media screen { color:red }</style><table>
    <tr><td>Job/PO Number:</td><td>#Smith &amp; Sons - Kitchen Remodel</td></tr>
    <tr><td>Ship To:</td><td>123 Elm Street, Seattle WA 98101</td></tr>
    <tr><td>Tracking Number:</td><td>${first}</td></tr>
    <tr><td><a href="https://www.homedepot.com/p/Cordless-Drill/12345">20V Cordless Drill Kit</a></td></tr>
    <tr><td>Ground</td><td>$129.00</td></tr></table>`;
  assert.equal(extractHomeDepotJobPO(html), 'Smith & Sons - Kitchen Remodel');
  assert.equal(extractHomeDepotItemName(html, first), '20V Cordless Drill Kit');
});

test('inline PO stops before unlabeled Customer Phone Number and rejects address', () => {
  assert.equal(extractHomeDepotJobPO('Job/PO Number #Jane Doe - Patio Customer Phone Number (555) 000-1111'),
    'Jane Doe - Patio');
  assert.equal(extractHomeDepotJobPO('Job/PO Number: 123 Elm Street, Seattle WA 98101\nTracking: 123456789012'), undefined);
  assert.equal(extractHomeDepotJobPO('Job/PO Number: #Lee &amp; Co. Tracking Number: 123456789012'), 'Lee & Co');
});

test('explicit plain descriptions associate to their own tracking, not CTA or carrier', () => {
  const body = `Shipment 1 of 2\nTracking Number: ${first}\nFedEx Ground\nItem: 18 in. LED Work Light
    \nView your order\nShipment 2 of 2\nTracking Number: ${second}\nUPS Standard\nProduct: 25 ft Extension Cord\nTotal: $32.00`;
  assert.equal(extractHomeDepotItemName(body, first), '18 in. LED Work Light');
  assert.equal(extractHomeDepotItemName(body, second), '25 ft Extension Cord');
});

test('HTML product image alt associates to its shipment, even before tracking', () => {
  const html = `<p>Shipment 1 of 2</p><img alt="Brass Door Handle Set" src="one.jpg">
    <p>Tracking Number: ${first}</p><p>Shipment 2 of 2</p>
    <img alt="Black Cabinet Knobs" src="two.jpg"><p>Tracking Number: ${second}</p>`;
  assert.equal(extractHomeDepotItemName(html, first), 'Brass Door Handle Set');
  assert.equal(extractHomeDepotItemName(html, second), 'Black Cabinet Knobs');
});

test('multiple distinct items in one shipment retain both names', () => {
  const html = `<p>Shipment 1 of 2</p><p>Tracking Number: ${first}</p>
    <a href="https://www.homedepot.com/p/Item-A/123">Ceramic Tile Box</a>
    <a href="https://www.homedepot.com/p/Item-B/456">Grout Mixing Paddle</a>
    <p>Shipment 2 of 2</p><p>Tracking Number: ${second}</p>
    <a href="https://www.homedepot.com/p/Item-C/789">Steel Putty Knife</a>`;
  assert.equal(extractHomeDepotItemName(html, first), 'Ceramic Tile Box, Grout Mixing Paddle');
  assert.equal(extractHomeDepotItemName(html, second), 'Steel Putty Knife');
});

test('repeated tracking URL and visible number identify the same shipment', () => {
  const html = `<a href="https://www.ups.com/track?tracknum=${first}">Track Shipment</a>
    <p>Shipment 1 of 2</p><p>Tracking Number: ${first}</p>
    <a href="https://www.homedepot.com/p/Drill/123"><img alt="20V Cordless Drill Kit" src="drill.jpg">20V Cordless Drill Kit</a>
    <img alt="20v cordless drill kit" src="duplicate.jpg">
    <p>Shipment 2 of 2</p><p>Tracking Number: ${second}</p>
    <a href="https://www.homedepot.com/p/Hammer/456">Steel Claw Hammer</a>`;
  assert.equal(extractHomeDepotItemName(html, first), '20V Cordless Drill Kit');
  assert.equal(extractHomeDepotItemName(html, second), 'Steel Claw Hammer');
});

test('without shipment headings, repeated tracking occurrences do not steal a neighboring product', () => {
  const html = `<a href="https://www.ups.com/track?tracknum=${first}">Track</a>
    <p>Tracking Number: ${first}</p>
    <a href="https://www.homedepot.com/p/Drill/123">20V Cordless Drill Kit</a>
    <p>Tracking Number: ${second}</p>
    <a href="https://www.homedepot.com/p/Hammer/456">Steel Claw Hammer</a>`;
  assert.equal(extractHomeDepotItemName(html, first), '20V Cordless Drill Kit');
  assert.equal(extractHomeDepotItemName(html, second), 'Steel Claw Hammer');
});

test('banner and logo image alts are not products', () => {
  const html = `<p>Tracking Number: ${first}</p>
    <img alt="Home Depot Logo"><img alt="Free Shipping">
    <img alt="Download the App"><img alt="Banner">`;
  assert.equal(extractHomeDepotItemName(html, first), undefined);
});

test('no explicit product / PO is safer than choosing shipping noise', () => {
  const html = `<p>Job/PO Number:</p><p>Tracking Number: ${first}</p>
    <a href="/track">Track your package</a><p>FedEx Ground</p>
    <p>123 Elm Street</p><p>Total $74.00</p><img alt="&nbsp" src="pixel.gif">`;
  assert.equal(extractHomeDepotJobPO(html), undefined);
  assert.equal(extractHomeDepotItemName(html, first), undefined);
  assert.equal(extractHomeDepotItemName('Description: UPS Ground', first), undefined);
});

test('repair only demonstrated garbage; keep manually named products and valid POs', () => {
  assert.equal(isDirtyHomeDepotPO('Business Expenses Customer Phone Number'), true);
  assert.equal(isDirtyHomeDepotPO('Smith & Sons - Kitchen Remodel'), false);
  assert.equal(isDirtyHomeDepotPO('Delivery Room Remodel'), false);
  assert.equal(isDirtyHomeDepotPO('Total Office Renovation'), false);
  assert.equal(isDirtyHomeDepotPO('Shipping Department Expansion'), false);
  assert.equal(isDirtyHomeDepotPO('Delivery Date: Tomorrow'), true);
  assert.equal(extractHomeDepotJobPO('Job/PO Number: #Delivery Room Remodel\nTracking Number: 123456789012'), 'Delivery Room Remodel');
  assert.equal(shouldUpgradeHomeDepotName('&nbsp', '20V Cordless Drill Kit'), true);
  assert.equal(shouldUpgradeHomeDepotName('Home Depot Package', '20V Cordless Drill Kit'), true);
  assert.equal(shouldUpgradeHomeDepotName('Ground', '20V Cordless Drill Kit'), true);
  assert.equal(shouldUpgradeHomeDepotName('My Handpicked Drill', '20V Cordless Drill Kit'), false);
  assert.equal(shouldUpgradeHomeDepotName('Home Depot Package', 'FedEx Ground'), false);
});