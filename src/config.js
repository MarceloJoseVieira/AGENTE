require('dotenv').config();

function required(name) {
    const value = process.env[name];

    if (!value) {
        throw new Error(`Variável obrigatória ausente: ${name}`);
    }

    return value;
}

module.exports = {
    mqtt: {
        url: required('MQTT_URL'),
        username: process.env.MQTT_USER || undefined,
        password: process.env.MQTT_PASSWORD || undefined,
        clientId: process.env.MQTT_CLIENT_ID || `agente-${Date.now()}`,
        inputTopic: 'bot/entrada',
        outputTopic: 'bot/saida',
        tvStateTopic: 'bot/estado/tv',
        statusTopic: 'bot/agente/status'
    },

    openrouter: {
        apiKey: required('OPENROUTER_API_KEY'),
        model: process.env.OPENROUTER_MODEL ||
            'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
        baseUrl: process.env.OPENROUTER_BASE_URL ||
            'https://openrouter.ai/api/v1'
    },

    homeAssistant: {
        url: required('HA_URL').replace(/\/+$/, ''),
        token: required('HA_TOKEN')
    }
};