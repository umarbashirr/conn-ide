/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** The pages of Conn's an editor window has. */
export const enum ConnPage {
	Chat = 'chat',
	Settings = 'settings'
}

export interface IConnBounds {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

/** Where an editor window has a page of Conn's, and for which folder. */
export interface IConnPlacement {
	readonly page: ConnPage;
	readonly bounds: IConnBounds;
	readonly visible: boolean;
	readonly folder?: string;
}

/** An editor window's theme, for Conn's pages. */
export interface IConnColors {
	readonly dark: boolean;
	readonly background: string;
	/** Styles for the chat in this window. */
	readonly panel: string;
	/** Styles for the agent window and Conn's settings, and the color behind it. None when Conn has those colors itself. */
	readonly agent?: string;
	readonly ground?: string;
	/** What says that an agent uses a page of the browser, by the names Conn's `overlay.html` has for them. */
	readonly overlay?: { readonly [name: string]: string };
}

/** A file an agent has finished with. Without `before` there is nothing to review: it did not change, or cannot be put back. */
export interface IConnEdited {
	readonly path: string;
	readonly before?: string;
	readonly created?: boolean;
}

/** A place in a file that was clicked in the chat. */
export interface IConnOpen {
	readonly path: string;
	readonly line?: number;
}

/** Whole lines of a file for an agent to rewrite, and what is around them. */
export interface IConnRewrite {
	readonly path: string;
	readonly language: string;
	readonly folder?: string;
	readonly above: string;
	readonly lines: string;
	readonly below: string;
	readonly instruction: string;
}

/** Whole lines picked in an editor to talk about. */
export interface IConnCode {
	readonly name: string;
	/** Where they are on the disk, if they are. */
	readonly path?: string;
	readonly from: number;
	readonly to: number;
	/** Left out when there is too much of it. The agent then reads the file. */
	readonly code?: string;
	/** The file on the disk is not like this yet. */
	readonly unsaved?: boolean;
}

/** A folder nobody has trusted yet, and what stays off for that. The words are Conn's, the names in them the folder's. */
export interface IConnTrustNotice {
	readonly dir: string;
	readonly items: readonly string[];
	/** An agent that does not start there at all until it is trusted. */
	readonly runsAnyway?: string | null;
	/** The same, word for word. */
	readonly exactly: readonly { readonly label: string; readonly lines: readonly string[]; readonly more: number }[];
	/** The folder it is in, if that one could be meant too. */
	readonly parent?: string | null;
}

/** Whether a folder is trusted, and with `parent` every folder beside it. */
export interface IConnTrust {
	readonly folder: string;
	readonly trusted: boolean;
	readonly parent?: boolean;
}

/** A chat that was had before, for the list of them. */
export interface IConnChat {
	readonly id: string;
	readonly title: string;
	readonly at: number;
	/** The chat the window has now. */
	readonly current?: boolean;
}

/** A chat the window has open, in a tab. */
export interface IConnOpenChat {
	/** Its name in the page. A page that loads again has others. */
	readonly key?: string;
	/** Its id, from the first message on. */
	readonly session?: string;
	readonly title: string;
	readonly state?: 'working' | 'waiting' | 'finished';
}

export interface IConnOpenChats {
	readonly chats: readonly IConnOpenChat[];
	/** The key of the one on show. */
	readonly active: string;
	/** Which page has them. One that loads again is another, and has none of those there were. */
	readonly page: number;
}

/** A key pressed in a page of Conn's that is not for that page. */
export interface IConnKey {
	readonly page: ConnPage;
	readonly key: string;
	readonly code: string;
	readonly keyCode: number;
	readonly ctrlKey: boolean;
	readonly shiftKey: boolean;
	readonly altKey: boolean;
	readonly metaKey: boolean;
}

/** From an editor window to the main process. */
export const enum ConnRequest {
	Place = 'vscode:connPlace',
	/** Gives the keyboard to the ConnPage it carries. */
	Focus = 'vscode:connFocus',
	/** Goes to the section it carries, in the settings of this window. */
	Settings = 'vscode:connSettings',
	/** The tab with the settings is closed. */
	SettingsClosed = 'vscode:connSettingsClosed',
	/** Carries the window's IConnColors. */
	Colors = 'vscode:connColors',
	/** Answers with a picture of the ConnPage it carries, for while something of the editor's is over it. */
	Picture = 'vscode:connPicture',
	/** Goes to the agent window. */
	Agent = 'vscode:connAgent',
	/** A new chat in this window. */
	NewChat = 'vscode:connNewChat',
	/** Answers with the folder's chats as IConnChat[], the newest first. */
	Chats = 'vscode:connChats',
	/** Opens the chat with this id, and answers whether there is one. */
	OpenChat = 'vscode:connOpenChat',
	/** Answers with the IConnOpenChats there are, for a window that loads again beside a page that did not. */
	OpenChats = 'vscode:connWhichChats',
	/** Goes to the open chat with this key. */
	ShowChat = 'vscode:connShowChat',
	/** Puts it away. An agent at work in it stops. */
	CloseChat = 'vscode:connCloseChat',
	/** Lets the person point at something in the browser tab with this id, for the chat. The same again calls that off. Answers why not, if so. */
	Pick = 'vscode:connPick',
	/** Puts the IConnCode[] it carries with what is being written in this window's chat. */
	Code = 'vscode:connCode',
	/** Goes on with this window's chat in the agent window. Answers with why not, if it cannot. */
	MoveChat = 'vscode:connMoveChat',
	/** Carries the IConnTrust a person gave in the editor, and answers with why Conn did not take it on, if so. */
	Trust = 'vscode:connSayTrust',
	/** Takes an IConnRewrite, answers with `{ lines }` or `{ error }`. */
	Rewrite = 'vscode:connRewrite'
}

/** From the main process to an editor window. The edits go to every window, for whichever has the file. */
export const enum ConnEvent {
	/** The chat wants to be seen: a notification of its was clicked. */
	Reveal = 'vscode:connReveal',
	/** Conn did not start. Carries the reason. */
	Failed = 'vscode:connFailed',
	/** Which chats are open. Carries IConnOpenChats. */
	OpenChats = 'vscode:connOpenChats',
	/** Pointing at something was asked for in the chat. */
	Pick = 'vscode:connAskPick',
	/** Whether the person is pointing at something. */
	Picking = 'vscode:connPicking',
	/** Carries an IConnKey. */
	Key = 'vscode:connKey',
	/** An agent is about to write a file. Carries its path. */
	Editing = 'vscode:connEditing',
	/** It is done with it. Carries an IConnEdited. */
	Edited = 'vscode:connEdited',
	/** A file was clicked in the chat. Carries an IConnOpen. */
	Open = 'vscode:connOpen',
	/** The changes were asked for in the chat. */
	Review = 'vscode:connReview',
	/** Conn's settings were asked for in the chat. Carries the section, if it is about one. */
	ShowSettings = 'vscode:connShowSettings',
	/** The theme is to be chosen, which is the editor's. */
	ChooseTheme = 'vscode:connChooseTheme',
	/** A link was clicked in the chat. Carries its address. */
	Browse = 'vscode:connBrowse',
	/** An agent is at work in a tab of the browser. Carries its id. */
	ShowTab = 'vscode:connShowTab',
	/** A command in the chat is to be run. Carries it. */
	Run = 'vscode:connRun',
	/** The chat's folder is to be asked about. Carries an IConnTrustNotice, and ConnRequest.Trust is the answer. */
	AskTrust = 'vscode:connAskTrust',
	/** What Conn knows about the window's folder. Carries an IConnTrust. */
	Trust = 'vscode:connTrust',
	/** Something was clicked in the chat that only the agent window has room for. */
	Move = 'vscode:connMove'
}
