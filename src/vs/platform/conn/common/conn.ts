/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** `agent`: Conn has the window, under the title bar. `docked`: its chat is beside the code. */
export type ConnMode = 'agent' | 'docked';

export interface IConnBounds {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

/** Where an editor window wants Conn. There is one Conn, and the window that claimed it last has it. */
export interface IConnPlacement {
	readonly mode: ConnMode;
	readonly bounds: IConnBounds;
	readonly visible: boolean;
	readonly claim: boolean;
	readonly folder?: string;
}

/** A picture of one of Conn's views, where it is within Conn's bounds. */
export interface IConnPicture {
	readonly bounds: IConnBounds;
	readonly url: string;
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

/** From an editor window to the main process. */
export const enum ConnRequest {
	Place = 'vscode:connPlace',
	Focus = 'vscode:connFocus',
	Picture = 'vscode:connPicture',
	/** Takes an IConnRewrite, answers with `{ lines }` or `{ error }`. */
	Rewrite = 'vscode:connRewrite'
}

/** From the main process to the editor window that has Conn. The edits go to every window, for whichever has the file. */
export const enum ConnEvent {
	/** The person came to this window, and Conn is in another. */
	Come = 'vscode:connCome',
	/** The switch's shortcut was pressed in Conn. */
	Switch = 'vscode:connSwitch',
	/** Conn wants to be seen: a notification of its was clicked. */
	Reveal = 'vscode:connReveal',
	/** Conn's window was closed or hidden from inside Conn. */
	PutAway = 'vscode:connPutAway',
	/** Another editor window has it now. */
	Moved = 'vscode:connMoved',
	/** It did not start. Carries the reason. */
	Failed = 'vscode:connFailed',
	/** An agent is about to write a file. Carries its path. */
	Editing = 'vscode:connEditing',
	/** It is done with it. Carries an IConnEdited. */
	Edited = 'vscode:connEdited',
	/** A file was clicked in the docked chat. Carries an IConnOpen. */
	Open = 'vscode:connOpen',
	/** The changes were asked for in the docked chat. */
	Review = 'vscode:connReview',
	/** Something was clicked in the docked chat that only Agent mode has room for. */
	Widen = 'vscode:connWiden'
}
