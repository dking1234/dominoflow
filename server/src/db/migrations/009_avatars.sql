-- Profile photos. The key is random and changes with every new photo, so the image URL can be
-- cached forever and served without a login (like a chat app's avatar CDN link).
ALTER TABLE users ADD COLUMN avatar_key text UNIQUE;
ALTER TABLE users ADD COLUMN avatar_mime text;
