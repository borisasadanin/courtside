# Exempel på lokal Pi-parkoppling

QR-koden innehåller JSON med offentlig identitet, HTTPS-adress och en base64-kodad Ed25519-publik nyckel. Detta exempel är helt syntetiskt och är inte en fungerande enhet:

```json
{"version":1,"deviceID":"example-pi-01","name":"Exempelhall","wifiURL":"https://pi.example.invalid","publicKey":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}
```

Skanna och bekräfta för att spara; välj därefter enheten. Val och parkoppling lagras lokalt i Keychain. Svep på en enhet för att glömma den. Formatet behöver samordnas med Pi-projektet före användning.
