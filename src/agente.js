const { z } = require('zod');
const mqtt = require('./mqtt');
const { mqtt: mqttConfig } = require('./config');
const { generateResponse } = require('./openrouter');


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

    try {
        text = await generateResponse(message.text);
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