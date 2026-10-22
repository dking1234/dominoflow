import { View, Text, StyleSheet } from 'react-native';
import Avatar from './Avatar';
import { colors } from '../theme';

/** Who a domino is on: the assignee(s), else the owner — photo, name and role. */
export default function CardPerson({ d }) {
  const assigned = d.assignees?.length ? d.assignees : null;
  const people = assigned ?? (d.owner_name ? [{ id: d.owner_id, name: d.owner_name, avatar: d.owner_avatar }] : []);
  const lead = people[0];
  const role = assigned ? (assigned.length > 1 ? `Assigned · +${assigned.length - 1}` : 'Assigned to') : lead ? 'Owner' : 'Nobody yet';
  return (
    <View style={styles.row}>
      {lead ? <Avatar name={lead.name} src={lead.avatar} size={30} /> : <Avatar name="?" size={30} />}
      {people.slice(1, 3).map((p) => (
        <View key={p.id} style={{ marginLeft: -10 }}>
          <Avatar name={p.name} src={p.avatar} size={20} />
        </View>
      ))}
      <View style={{ flex: 1 }}>
        <Text style={styles.name} numberOfLines={1}>
          {lead ? lead.name : 'Unassigned'}
        </Text>
        <Text style={styles.role}>{role}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { color: colors.text, fontSize: 13, fontWeight: '700' },
  role: { color: colors.muted, fontSize: 11 },
});
