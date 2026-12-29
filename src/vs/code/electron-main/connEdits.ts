/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Conn contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync, statSync } from 'fs';
import { isAbsolute, resolve } from '../../base/common/path.js';
import { IConnEdited } from '../../platform/conn/common/conn.js';

/** What Conn's agents call the tools that write files. Every agent's messages have Claude's shape by the time they are here. */
const EDITS = /^(?:Edit|Write|MultiEdit|NotebookEdit|apply_patch|edit|write)$/;
const LARGEST = 4 * 1024 * 1024;

interface IHunk { readonly before?: string; readonly after?: string }
interface IFileOfCall { readonly path?: string; readonly kind?: string; readonly movePath?: string | null; readonly hunks?: IHunk[] }
interface ICallInput { file_path?: string; filePath?: string; path?: string; old_string?: string; new_string?: string; edits?: { old_string?: string; new_string?: string }[]; files?: (string | IFileOfCall)[] }
interface IBlock { type?: string; id?: string; name?: string; input?: ICallInput; tool_use_id?: string; content?: unknown; is_error?: boolean }
interface IMessage { type?: string; tool_use_id?: string; input?: ICallInput; message?: { content?: IBlock[] | string } }

/** A file's text, `null` when there is no such file, `undefined` when it is not text that can be put back as it was. */
type Contents = string | null | undefined;

interface ICall { readonly chat: string; input: ICallInput; readonly before: Map<string, Contents> }

/**
 * Follows the edits of Conn's agents by the messages Conn sends its own page, and says what each file was before.
 *
 * That is read from the disk as a call starts, never taken from the message: Conn masks vault values in messages, and
 * an undo would write the mask into the file.
 */
export class ConnEdits {

	private readonly calls = new Map<string, ICall>();

	constructor(
		private readonly folder: (chat: string) => string | undefined,
		private readonly onEditing: (path: string) => void,
		private readonly onEdited: (edited: IConnEdited) => void
	) { }

	heard(channel: string, payload: unknown): void {
		const { chat = '', msg } = (payload ?? {}) as { chat?: string; msg?: IMessage };
		if (channel === 'agent:closed') {
			this.finishAll(chat);
		} else if (channel === 'agent:message' && msg) {
			const blocks = Array.isArray(msg.message?.content) ? msg.message.content : [];
			switch (msg.type) {
				case 'assistant':
					for (const block of blocks) {
						if (block.type === 'tool_use' && block.id && block.input && EDITS.test(block.name ?? '')) {
							this.start(chat, block.id, block.input);
						}
					}
					break;
				// Some agents say which file only once the call is under way.
				case 'tool_input':
					if (msg.tool_use_id && msg.input && (msg.input.files || this.calls.has(`${chat} ${msg.tool_use_id}`))) {
						this.start(chat, msg.tool_use_id, msg.input);
					}
					break;
				case 'user':
					for (const block of blocks) {
						if (block.type === 'tool_result' && block.tool_use_id) {
							this.finish(`${chat} ${block.tool_use_id}`, block.is_error ? undefined : JSON.stringify(block.content ?? ''));
						}
					}
					break;
				// A call that was stopped has no result of its own.
				case 'result': this.finishAll(chat); break;
			}
		}
	}

	private start(chat: string, id: string, input: ICallInput): void {
		const key = `${chat} ${id}`;
		let call = this.calls.get(key);
		if (call) {
			call.input = { ...call.input, ...input };
		} else {
			this.calls.set(key, call = { chat, input, before: new Map() });
		}
		for (const { path } of this.filesOf(call)) {
			if (!call.before.has(path)) {
				call.before.set(path, this.read(path));
				this.onEditing(path);
			}
		}
	}

	private finishAll(chat: string): void {
		for (const [key, call] of [...this.calls]) {
			if (call.chat === chat) {
				this.finish(key, undefined);
			}
		}
	}

	/** `result` is what the call answered, when it went well. */
	private finish(key: string, result: string | undefined): void {
		const call = this.calls.get(key);
		if (!call) {
			return;
		}
		this.calls.delete(key);
		const files = this.filesOf(call);
		for (const [path, seen] of call.before) {
			const now = this.read(path);
			let before = seen;
			if (seen === now && typeof now === 'string' && result !== undefined) {
				// Nothing changed, or the agent was quicker than its message.
				const file = files.find(file => file.path === path);
				before = file?.kind === 'add' || /File created successfully/.test(result) ? null : unapply(now, file?.hunks ?? []);
			}
			const known = typeof now === 'string' && before !== undefined && before !== now;
			this.onEdited(known ? { path, before: before ?? '', created: before === null } : { path });
		}
	}

	private filesOf({ chat, input }: ICall): (IFileOfCall & { path: string })[] {
		const at = (path: string) => isAbsolute(path) ? path : resolve(this.folder(chat) ?? '/', path);
		if (Array.isArray(input.files) && input.files.length) {
			return input.files
				.map(file => typeof file === 'string' ? { path: file } : file)
				.filter((file): file is IFileOfCall & { path: string } => !!file?.path && file.kind !== 'delete' && !file.movePath)
				.map(file => ({ ...file, path: at(file.path) }));
		}
		const path = input.file_path ?? input.filePath ?? input.path;
		if (typeof path !== 'string' || !path) {
			return [];
		}
		const edits = Array.isArray(input.edits) ? input.edits : [input];
		return [{ path: at(path), hunks: edits.map(edit => ({ before: edit.old_string, after: edit.new_string })) }];
	}

	private read(path: string): Contents {
		try {
			// eslint-disable-next-line local/code-no-sync-fs -- The agent writes the file right after its message, so an awaited read could return the new text as the old one.
			const stat = statSync(path);
			if (!stat.isFile() || stat.size > LARGEST) {
				return undefined;
			}
			// eslint-disable-next-line local/code-no-sync-fs -- As above; the size is bounded by the check before it.
			const bytes = readFileSync(path);
			return bytes.includes(0) ? undefined : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		} catch (error) {
			return error.code === 'ENOENT' ? null : undefined;
		}
	}
}

/** `text` as it was before `hunks`, when every one of them can be found in it exactly once. */
function unapply(text: string, hunks: readonly IHunk[]): string | undefined {
	let before = text;
	for (const hunk of [...hunks].reverse()) {
		const at = hunk.after ? before.indexOf(hunk.after) : -1;
		if (at < 0 || hunk.before === undefined || hunk.before.includes('[vault: ') || before.indexOf(hunk.after!, at + 1) >= 0) {
			return undefined;
		}
		before = before.slice(0, at) + hunk.before + before.slice(at + hunk.after!.length);
	}
	return hunks.length ? before : undefined;
}
