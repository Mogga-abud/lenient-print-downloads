# Lenient Print — POS Integration Guide

**Version:** 0.2.4
**Audience:** POS developers integrating with the Lenient Print local service
**Service repo:** `lenient-print-service`

---

## What this is

Lenient Print is a local Windows service that receives print jobs over HTTP
and forwards raw ESC/POS bytes to a thermal printer on the LAN. The POS
(web or native) sends a JSON payload to `http://<pc-ip>:9101/print`. The
service queues the job, builds the ESC/POS byte stream, and transmits it
to the printer over TCP port 9100.

This doc is the contract between the POS and the print service. Read it
before writing any client code.

---

## Base URL and port
