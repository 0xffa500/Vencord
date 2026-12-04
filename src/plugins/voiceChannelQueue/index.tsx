/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

// AI disclosure: Entirely AI-written with Copilot SDK in VS Code; human review is required before contribution.

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { ChannelStore, Menu, PermissionsBits, PermissionStore, showToast, UserStore, VoiceStateStore } from "@webpack/common";

const { selectVoiceChannel } = findByPropsLazy("selectVoiceChannel", "selectChannel");
const queuedChannelIds: string[] = [];

let pendingJoinId: string | undefined;
let pendingJoinTimeout: ReturnType<typeof setTimeout> | undefined;
let lastSelfVoiceChannelId: string | undefined;
let queueCheckRequested = false;

function isVoiceChannel(channel: { type: number; }) {
    return channel.type === 2 || channel.type === 13;
}

function isFull(channel: { id: string; userLimit: number; }) {
    return channel.userLimit > 0
        && Object.keys(VoiceStateStore.getVoiceStatesForChannel(channel.id)).length >= channel.userLimit;
}

function clearPendingJoin() {
    clearTimeout(pendingJoinTimeout);
    pendingJoinTimeout = undefined;
    pendingJoinId = undefined;
    queueCheckRequested = false;
}

function processQueue() {
    if (pendingJoinId) {
        queueCheckRequested = true;
        return;
    }

    if (VoiceStateStore.isCurrentClientInVoiceChannel()) return;

    for (let i = 0; i < queuedChannelIds.length; i++) {
        const channelId = queuedChannelIds[i];
        const channel = ChannelStore.getChannel(channelId);

        if (!channel || !isVoiceChannel(channel)) {
            queuedChannelIds.splice(i--, 1);
            continue;
        }

        if (isFull(channel)) continue;

        pendingJoinId = channelId;
        pendingJoinTimeout = setTimeout(() => {
            const shouldRetry = queueCheckRequested;
            clearPendingJoin();
            if (shouldRetry) processQueue();
        }, 10_000);

        try {
            selectVoiceChannel(channelId);
        } catch (error) {
            clearPendingJoin();
            console.error("[VoiceChannelQueue] Failed to join queued voice channel", error);
            showToast({ text: "Could not join the queued voice channel", variant: "critical" });
        }

        return;
    }
}

function scheduleQueueCheck() {
    setTimeout(processQueue, 0);
}

function toggleQueuedChannel(channel: { id: string; }) {
    const index = queuedChannelIds.indexOf(channel.id);

    if (index !== -1) {
        if (pendingJoinId === channel.id) return;

        queuedChannelIds.splice(index, 1);
        showToast({ text: "Removed voice channel from queue" });
        return;
    }

    queuedChannelIds.push(channel.id);
    showToast({ text: "Added voice channel to queue" });
    processQueue();
}

const channelContextMenu: NavContextMenuPatchCallback = (children, { channel }) => {
    if (!channel || !isVoiceChannel(channel)) return;

    const isQueued = queuedChannelIds.includes(channel.id);
    if (!isQueued && (!PermissionStore.can(PermissionsBits.CONNECT, channel) || !isFull(channel))) return;

    children.push(
        <Menu.MenuItem
            id="vc-voice-channel-queue"
            label={isQueued
                ? pendingJoinId === channel.id ? "Joining voice channel…" : "Remove from voice queue"
                : "Queue to join voice channel"}
            disabled={pendingJoinId === channel.id}
            action={() => toggleQueuedChannel(channel)}
        />
    );
};

export default definePlugin({
    name: "VoiceChannelQueue",
    description: "Queue for full voice channels and join when a spot opens",
    tags: ["Voice", "Utility"],
    authors: [Devs.Anonymous],
    contextMenus: {
        "channel-context": channelContextMenu
    },

    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: {
            voiceStates: {
                userId: string;
                channelId?: string | null;
                oldChannelId?: string | null;
            }[];
        }) {
            const userId = UserStore.getCurrentUser()?.id;

            for (const state of voiceStates) {
                if (state.userId === userId) {
                    if (state.channelId && state.channelId !== lastSelfVoiceChannelId) {
                        lastSelfVoiceChannelId = state.channelId;
                        if (queuedChannelIds.length) {
                            queuedChannelIds.length = 0;
                            clearPendingJoin();
                            showToast({ text: "Joined a voice channel; cleared the voice queue" });
                        }
                        return;
                    }

                    if (state.channelId === null || state.channelId === undefined) {
                        lastSelfVoiceChannelId = undefined;
                        scheduleQueueCheck();
                    }
                }

                if (queuedChannelIds.includes(state.channelId ?? "") || queuedChannelIds.includes(state.oldChannelId ?? "")) {
                    scheduleQueueCheck();
                }
            }
        }
    },

    start() {
        const userId = UserStore.getCurrentUser()?.id;
        lastSelfVoiceChannelId = userId
            ? VoiceStateStore.getVoiceStateForUser(userId)?.channelId ?? undefined
            : undefined;
    },

    stop() {
        queuedChannelIds.length = 0;
        clearPendingJoin();
        lastSelfVoiceChannelId = undefined;
    }
});
