const { z } = require('zod');
const mqtt = require('./mqtt');
const { mqtt: mqttConfig } = require('./config');
const { generateResponse } = require('./openrouter');
const { executeConfirmedTool } = require('./ferramentas');
const { homeAssistant } = require('./config');

const pendingConfirmations = new Map();
const CONFIRMATION_TIMEOUT_MS = 60_000;

const inputMessageSchema = z.object({
    from: z.string().min(1),
    chatId: z.string().min(1),
    text: z.string().min(1),
    messageType: z
        .enum(['text', 'audio'])
        .optional(),
    messageId: z.string().optional(),
    timestamp: z.string().optional()
}).strict();

async function handleMessage(payload) {
    let rawMessage;

    try {
        rawMessage = JSON.parse(payload.toString());
    } catch {
        console.error('Mensagem MQTT não contém JSON válido.');
        return;
    }

    const result = inputMessageSchema.safeParse(rawMessage);

    if (!result.success) {
        console.error(
            'Payload inválido recebido em bot/entrada:',
            result.error.issues
        );
        return;
    }

    const message = result.data;

    console.log('Mensagem recebida pelo agente:', {
        from: message.from,
        text: message.text,
        messageId: message.messageId
    });

    let text;

    const confirmationResult = await processConfirmation(message);

    if (confirmationResult?.handled) {
        const response = {
            to: message.chatId,
            text: confirmationResult.text,
            messageId: message.messageId,
            timestamp: new Date().toISOString()
        };

        await mqtt.publish(
            mqttConfig.outputTopic,
            response
        );

        return;
    }

    try {
        text = await generateResponse(message.text);
    } catch (error) {
        console.error('Erro ao consultar o OpenRouter:', error.message);

        text = 'Não consegui processar sua mensagem no momento. Tente novamente em instantes.';
    }

    const requestedAction =
        getRequestedConfirmationAction(text);

    if (requestedAction) {
        createConfirmation(
            message.chatId,
            requestedAction
        );
    }

    const response = {
        to: message.chatId,
        text,
        messageId: message.messageId,
        timestamp: new Date().toISOString()
    };

    try {
        await mqtt.publish(mqttConfig.outputTopic, response);
        console.log('Resposta do LLM publicada em bot/saida.');
    } catch (error) {
        console.error(
            'Erro ao publicar resposta MQTT:',
            error.message
        );
    }
}

function normalizeText(text) {
    return text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toLowerCase();
}

function isConfirmation(text) {
    return [
        'sim',
        'sim, pode',
        'pode',
        'confirmo',
        'confirmar',
        'executar',
        'pode executar'
    ].includes(normalizeText(text));
}

function isCancellation(text) {
    return [
        'nao',
        'não',
        'cancela',
        'cancelar',
        'pare',
        'parar'
    ].includes(normalizeText(text));
}

async function processConfirmation(message) {
    const pending = getPendingConfirmation(message.chatId);

    if (!pending) {
        return null;
    }

    if (isCancellation(message.text)) {
        pendingConfirmations.delete(message.chatId);

        return {
            handled: true,
            text: 'A ação foi cancelada. Nenhuma alteração foi executada.'
        };
    }

    if (!isConfirmation(message.text)) {
        return {
            handled: true,
            text:
                'Existe uma ação aguardando confirmação. ' +
                'Responda apenas "sim" para executar ou "não" para cancelar.'
        };
    }

    pendingConfirmations.delete(message.chatId);

    const result = await executeConfirmedTool(
        pending.action,
        homeAssistant
    );

    if (!result.ok) {
        return {
            handled: true,
            text:
                'Não foi possível executar a ação: ' +
                result.error
        };
    }

    return {
        handled: true,
        text: result.message
    };
}

function createConfirmation(chatId, action) {
    const expiresAt = Date.now() + CONFIRMATION_TIMEOUT_MS;

    pendingConfirmations.set(chatId, {
        action,
        expiresAt
    });
}

function getRequestedConfirmationAction(text) {
    const normalized = normalizeText(text);

    if (
        normalized.includes('globoplay') &&
        (
            normalized.includes('confirma') ||
            normalized.includes('confirmacao') ||
            normalized.includes('nenhuma acao foi executada')
        )
    ) {
        return 'solicitar_ligar_tv_globoplay';
    }

    if (
        (
            normalized.includes('desligar') ||
            normalized.includes('desliga')
        ) &&
        normalized.includes('tv') &&
        (
            normalized.includes('confirma') ||
            normalized.includes('confirmacao') ||
            normalized.includes('nenhuma acao foi executada')
        )
    ) {
        return 'solicitar_desligar_tv';
    }

    return null;
}

function getPendingConfirmation(chatId) {
    const pending = pendingConfirmations.get(chatId);

    if (!pending) {
        return null;
    }

    if (Date.now() > pending.expiresAt) {
        pendingConfirmations.delete(chatId);
        return null;
    }

    return pending;
}

async function main() {
    try {
        await mqtt.connect();

        console.log('Agente conectado ao MQTT:', mqttConfig.url);
        console.log('Modelo OpenRouter:', process.env.OPENROUTER_MODEL);

        mqtt.subscribe(
            mqttConfig.inputTopic,
            payload => {
                handleMessage(payload).catch(error => {
                    console.error(
                        'Erro inesperado ao processar mensagem:',
                        error
                    );
                });
            }
        );
    } catch (error) {
        console.error(
            'Não foi possível iniciar o agente:',
            error.message
        );

        process.exitCode = 1;
    }
}

mqtt.client.on('reconnect', () => {
    console.log('Agente tentando reconectar ao MQTT...');
});

mqtt.client.on('error', error => {
    console.error('Erro MQTT do agente:', error.message);
});

main();