export type RoomKind = 'channel' | 'project' | 'direct' | 'group';
export type ChatPerson = { id: string; name: string; online: boolean };
export type ChatPrefs = { quietStart: string | null; quietEnd: string | null; notifyDM: boolean; notifyMentions: boolean; notifyReplies: boolean; notifyReactions: boolean; receipts: boolean; channelReceipts?: boolean };
export type Room = {
  id: string; name: string; kind: RoomKind; private: boolean; archived: boolean; announcement: boolean;
  members: string[]; canManage: boolean; canPost: boolean; favorite: boolean; notify: 'default'|'all'|'mute';
  lastRead: number; unread: number; mentions: number; latest: string | null; preview: string;
};
export type ChatHome = { me: string; manager: boolean; admin: boolean; people: ChatPerson[]; rooms: Room[]; prefs: ChatPrefs };
export type ChatFile = { id: string; name: string; type: string; size: number };
export type Post = {
  id: string; seq: number; roomId: string; authorId: string; author: string; text: string; createdAt: string;
  edited: boolean; deleted: boolean; pinned: boolean; saved: boolean; parentId: string|null; replies: number;
  mentions: string[]; everyone: boolean; files: ChatFile[]; reactions: Record<string,string[]>; readBy: string[];
};
export type PostInput = {roomId:string; text:string; requestId:string; parentId?:string; mentions?:string[]; everyone?:boolean; fileIds?:string[]; forwardId?:string};
export type SearchInput = {roomId?:string; q?:string; authorId?:string; from?:string; to?:string; filter?:'mentions'|'saved'|'threads'|'pins'|'photos'|'files'|'unread'; before?:number; after?:number; around?:string; parentId?:string};
export type ChatAction =
 | {action:'create'; name:string; kind:RoomKind; private:boolean; members:string[]; announcement?:boolean}
 | {action:'manage'; roomId:string; name?:string; archived?:boolean; members?:string[]; announcement?:boolean}
 | {action:'room'; roomId:string; favorite?:boolean; notify?:Room['notify']}
 | {action:'prefs'; prefs:ChatPrefs}
 | {action:'read'; roomId:string; seq:number}
 | {action:'send'; post:PostInput}
 | {action:'edit'; id:string; text:string}
 | {action:'delete'|'pin'|'save'; id:string}
 | {action:'react'; id:string; emoji:string};
