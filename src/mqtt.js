const mqtt = require('mqtt');
const { mqtt: config } = require('./config');

const client = mqtt.connect(config.url, {
    clientId: config.clientId,
    username: config.username,
    password: config.password,
    clean: true,
    reconnectPeriod: 5000
});

function connect() {
    return new Promise((resolve, reject) => {
        const onConnect = () => {
            cleanup();
            resolve();
        };

        const onError = error => {
            cleanup();
            reject(error);
        };

        function cleanup() {
            client.off('connect', onConnect);
            client.off('error', onError);
        }

        client.once('connect', onConnect);
        client.once('error', onError);
    });
}

function subscribe(topic, handler) {
    client.subscribe(topic, { qos: 1 }, error => {
        if (error) {
            console.error(`Erro ao assinar ${topic}:`, error.message);
            return;
        }

        console.log(`Agente assinado no tópico: ${topic}`);
    });

    client.on('message', (receivedTopic, payload) => {
        if (receivedTopic !== topic) {
            return;
        }

        handler(payload);
    });
}

function publish(topic, payload) {
    return new Promise((resolve, reject) => {
        client.publish(
            topic,
            JSON.stringify(payload),
            { qos: 1 },
            error => {
                if (error) {
                    reject(error);
                    return;
                }

                resolve();
            }
        );
    });
}

module.exports = {
    client,
    connect,
    subscribe,
    publish
};