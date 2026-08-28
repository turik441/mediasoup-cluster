@echo off
cd /d %~dp0
start "master" cmd /c "npm run start:master > logs/master.log 2>&1"
start "producer" cmd /c "npm run start:slave:producer > logs/slave-producer.log 2>&1"
start "consumer" cmd /c "npm run start:slave:consumer > logs/slave-consumer.log 2>&1"
