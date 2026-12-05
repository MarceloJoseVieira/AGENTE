const { z } = require('zod');
const mqtt = require('./mqtt');
const { mqtt: mqttConfig } = require('./config');
const { generateResponse } = require('./openrouter');

let currentTvState = null;

/**
 * Contrato esperado no tópico bot/entrada.
 * O schema rejeita campos extras e impede payloads incompletos.
 */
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

/**
 * Processa uma mensagem MQTT enviada pelo bot WhatsApp.
 * O fluxo é: decodificar JSON, validar, consultar o LLM e publicar a resposta.
 */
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

    try {
        text = await generateResponse(message.text, {tvState: currentTvState});
    } catch (error) {
        console.error('Erro ao consultar o OpenRouter:', error.message);

        text = 'Não consegui processar sua mensagem no momento. Tente novamente em instantes.';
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

/**
 * Processa notificações de estado da TV publicadas pelo Home Assistant.
 * Esse fluxo não chama o LLM; apenas atualiza o contexto local do agente.
 */
function handleTvState(payload) {
    let stateMessage;

    try {
        stateMessage = JSON.parse(payload.toString());
    } catch {
        console.error(
            'Mensagem inválida recebida em bot/estado/tv.'
        );
        return;
    }

    if (
        stateMessage.entity_id !==
        'media_player.sala_de_estar_32_semp_roku_tv'
    ) {
        console.error(
            'Entidade de TV não autorizada:',
            stateMessage.entity_id
        );
        return;
    }

    currentTvState = {
        entityId: stateMessage.entity_id,
        state: stateMessage.new_state,
        source: stateMessage.source || '',
        friendlyName: stateMessage.friendly_name || '',
        timestamp: stateMessage.timestamp || new Date().toISOString()
    };

    console.log(
        'Estado atual da TV armazenado:',
        currentTvState
    );
}

/**
 * Inicializa o agente: conecta ao MQTT e registra os handlers dos tópicos.
 */
async function main() {
    try {
        await mqtt.connect();

        console.log('Agente conectado ao MQTT:', mqttConfig.url);
        console.log('Modelo OpenRouter:', process.env.OPENROUTER_MODEL);

        await mqtt.publish(
            mqttConfig.statusTopic,
            {
                status: 'online',
                timestamp: new Date().toISOString()
            },
            {
                retain: true
            }
        );

        console.log(
            'Status do agente publicado em:',
            mqttConfig.statusTopic
        );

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

        mqtt.subscribe(
            mqttConfig.tvStateTopic,
            payload => {
                handleTvState(payload);
            }
        );

        setInterval(() => {
            mqtt.publish(
                mqttConfig.statusTopic,
                {
                    status: 'online',
                    timestamp: new Date().toISOString()
                },
                {
                    retain: true
                }
            ).catch(error => {
                console.error(
                    'Erro ao publicar heartbeat do agente:',
                    error.message
                );
            });
        }, 30_000);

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