import type { ViewSource, ViewRef } from './connect-views';

export type ConnectCall = 'creating'|'uncertain'|'failed'|'ready'|'launched'|'joined'|'ending'|'ended'|'cancelling'|'cancelled';
export type ConnectScope = 'off'|'audio'|'screen'|'camera';
export type ConnectCapture = 'off'|'pending'|'declined'|'inviting'|'requested'|'unknown'|'present'|'recording'|'stop_required'|'stopped';
export type ConnectRecapState = 'none'|'processing'|'review'|'failed'|'ready';
export type ConnectMethod = 'fireflies'|'zoom_computer'|'zoom_cloud';

export interface ConnectPerson { userId:string; name:string }
export interface ConnectMember extends ConnectPerson {
  role:'owner'|'participant';
  consent:ConnectScope|null;
  revoked:boolean;
  joined:boolean;
  launched:boolean;
}
export interface SessionCard {
  id:string;
  jobId:string;
  propertyId:string;
  ownerId:string;
  purpose:string;
  version:number;
  createdAt:string;
  expiresAt:string;
  call:ConnectCall;
  scope:ConnectScope;
  method:ConnectMethod;
  capture:ConnectCapture;
  recap:ConnectRecapState;
  members:ConnectMember[];
  sources:ViewSource[];
  existing:boolean;
  live:boolean;
  allAgreed:boolean;
  retentionDays:number|null;
  notice:string|null;
}
export interface SessionIndex {
  userId:string;
  job:{id:string;name:string;address:string;propertyId:string}|null;
  enabled:boolean;
  simulated:boolean;
  canCreate:boolean;
  unavailable:string|null;
  recording:boolean;
  audioOnly:boolean;
  retentionDays:number|null;
  staff:ConnectPerson[];
  sources:ViewSource[];
  sessions:SessionCard[];
}
export interface CreateSession {
  requestId:string;
  propertyId:string;
  purpose:string;
  participantIds:string[];
  scope:ConnectScope;
  method:ConnectMethod;
  sources:ViewRef[];
  joinUrl?:string;
  occurrenceId?:string;
}
export type SessionAction = {expectedVersion:number} & (
  | {kind:'join'|'joined'|'reconcile'|'check'|'stopped'|'end'|'cancel'|'confirm_end'|'decline'|'withdraw'|'unexpected_guest'}
  | {kind:'agree';scope:ConnectScope;method:ConnectMethod}
  | {kind:'invite'|'recording';rosterChecked:true}
  | {kind:'revoke';userId:string}
  | {kind:'attach'|'retry'|'detach'|'relink';meetingId?:string;reason?:string;confirmJobId?:string;confirmPropertyId?:string;confirmOwnerId?:string}
  | {kind:'review';candidateId:string;confirmed:true}
);
export interface RecapDetail {
  summary:string;
  playback:boolean;
  actions:{id:string;text:string;reviewed:boolean}[];
}
export interface RepairCandidate {meetingId:string;reason:string}
